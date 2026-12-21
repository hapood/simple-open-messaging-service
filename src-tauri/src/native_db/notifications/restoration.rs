#[cfg(test)]
mod tests {
    use super::*;
    use super::super::delivery::{ObservedCard, PlatformHandle};

    fn owner() -> Arc<LoginConnection> {
        LoginConnection::preparing(
            crate::login_session_store::LoginSessionId::try_from(uuid::Uuid::new_v4().to_string()).unwrap(),
            rusqlite::Connection::open_in_memory().unwrap(),
        )
    }

    fn card() -> ObservedCard {
        let id = uuid::Uuid::new_v4().to_string();
        ObservedCard {
            target: 7.into(),
            notification_id: id.clone(),
            handle: PlatformHandle::Macos { identifier: id },
        }
    }

    #[test]
    fn unsupported_does_not_schedule_an_empty_reconstruction() {
        let owner = owner();
        restore_observation(&owner, CardObservation::Unsupported).unwrap();
        assert!(owner.notification_reconstruction.try_lock().unwrap().is_none());
    }

    #[test]
    fn supported_empty_observation_schedules_reconstruction() {
        let owner = owner();
        restore_observation(&owner, CardObservation::Supported(vec![])).unwrap();
        assert_eq!(*owner.notification_reconstruction.try_lock().unwrap(), Some(vec![]));
    }

    #[test]
    fn imports_observed_identity_and_schedules_it_once() {
        let owner = owner();
        let card = card();
        let expected = vec![(card.target, card.notification_id.clone())];
        restore_observation(&owner, CardObservation::Supported(vec![card])).unwrap();
        assert_eq!(*owner.notification_reconstruction.try_lock().unwrap(), Some(expected.clone()));
        assert_eq!(owner.notification_delivery.lock().unwrap().reconstruction_candidates(), expected);
        assert!(restore_observation(&owner, CardObservation::Supported(vec![])).is_err());
    }

    #[test]
    fn busy_reconstruction_does_not_partially_import_cards() {
        let owner = owner();
        let _busy = owner.notification_reconstruction.try_lock().unwrap();
        assert!(restore_observation(&owner, CardObservation::Supported(vec![card()])).is_err());
        assert!(owner.notification_delivery.lock().unwrap().reconstruction_candidates().is_empty());
    }
}
