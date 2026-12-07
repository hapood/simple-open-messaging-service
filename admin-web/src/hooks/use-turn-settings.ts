import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getTurnSettings, setTurnSettings } from '@/api/turn-settings';

const turnSettingsKey = ['admin', 'settings', 'turn'];

export function useTurnSettings(enabled: boolean) {
  return useQuery({
    queryKey: turnSettingsKey,
    queryFn: getTurnSettings,
    enabled,
  });
}

export function useSetTurnSettings() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: setTurnSettings,
    // Mutation variables may contain a new secret; do not retain inactive mutations.
    gcTime: 0,
    onSuccess: (settings) => {
      queryClient.setQueryData(turnSettingsKey, settings);
    },
  });
}
