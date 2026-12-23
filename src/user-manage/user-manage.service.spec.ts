import { expect, it, vi } from 'vitest';
import { UserManageService } from './user-manage.service.js';

it('creates a local account even when the deployment identity is unbound', async () => {
  const user = { id: 7, account: 'alice' };
  const addUser = vi.fn().mockResolvedValue({ status: 0, data: user });
  const service = Object.create(
    UserManageService.prototype,
  ) as UserManageService;
  Object.assign(service, {
    userService: { addUser },
    deploymentIdentity: {
      requireDomain() {
        throw new Error('deployment identity domain is not configured');
      },
    },
  });

  await expect(service.createUser({ account: 'alice' })).resolves.toEqual(user);
  expect(addUser).toHaveBeenCalledWith({ account: 'alice', hashPwd: null });
});
