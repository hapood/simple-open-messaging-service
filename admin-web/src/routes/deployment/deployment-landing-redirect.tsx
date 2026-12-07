import { useEffect, useState } from 'react';
import { Navigate } from 'react-router-dom';
import {
  getDeploymentStatus,
  type DeploymentStatusResponse,
} from '@/api/deployment';

export function isFederationSetupComplete(
  status: DeploymentStatusResponse,
): boolean {
  return status.identity.bound && status.edge.config.mode !== 'bootstrap';
}

export function DeploymentLandingRedirect() {
  const [target, setTarget] = useState<'/dashboard' | '/deployment' | null>(
    null,
  );

  useEffect(() => {
    let active = true;
    getDeploymentStatus()
      .then((status) => {
        if (!active) return;
        setTarget(
          isFederationSetupComplete(status) ? '/dashboard' : '/deployment',
        );
      })
      .catch(() => {
        if (!active) return;
        setTarget('/dashboard');
      });
    return () => {
      active = false;
    };
  }, []);

  if (!target) return null;
  return <Navigate to={target} replace />;
}
