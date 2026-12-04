import { test, expect } from '@playwright/test';

test('account details and password updates persist and revoke other sessions', async ({ page, context, playwright, baseURL }) => {
  const available = await context.request.get('/api/auth/me');
  test.skip(available.status() !== 200 || !available.headers()['content-type']?.includes('application/json'), 'Needs the API and PostgreSQL');
  const email = `account-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.test`;
  const nextEmail = email.replace('account-', 'updated-');
  const password = 'Synthetic test password 183!';
  const nextPassword = 'Changed synthetic test password 927!';
  const headers = { 'X-Craftfolio': '1' };
  const register = await context.request.post('/api/auth/register', { headers, data: { email, password } });
  expect(register.status()).toBe(201);
  const other = await playwright.request.newContext({ baseURL });
  try {
    expect((await other.post('/api/auth/login', { headers, data: { email, password } })).status()).toBe(200);
    await page.goto('/#account');
    const profile = page.locator('[data-account-form="profile"]');
    await profile.locator('[name="username"]').fill('Alex Morgan');
    await profile.locator('[name="email"]').fill(nextEmail);
    await profile.locator('[name="currentPassword"]').fill('Incorrect password');
    await profile.getByRole('button', { name: 'Save account details' }).click();
    await expect(profile.getByRole('alert')).toContainText('incorrect');
    await profile.locator('[name="currentPassword"]').fill(password);
    await profile.getByRole('button', { name: 'Save account details' }).click();
    await expect(profile.getByRole('status')).toContainText('saved');
    expect((await (await other.get('/api/auth/me')).json()).user).toBeNull();
    expect((await (await context.request.get('/api/auth/me')).json()).user).toMatchObject({ email: nextEmail, username: 'Alex Morgan' });
    await page.reload();
    await expect(profile.locator('[name="username"]')).toHaveValue('Alex Morgan');
    await expect(profile.locator('[name="email"]')).toHaveValue(nextEmail);
    // Same email, new session on another device: password changes must revoke this too.
    expect((await other.post('/api/auth/login', { headers, data: { email: nextEmail, password } })).status()).toBe(200);
    const change = page.locator('[data-account-form="password"]');
    await change.locator('[name="currentPassword"]').fill(password);
    await change.locator('[name="newPassword"]').fill(nextPassword);
    await change.locator('[name="confirmPassword"]').fill('A different test password');
    await change.getByRole('button', { name: 'Update password' }).click();
    await expect(change.getByRole('alert')).toContainText('do not match');
    await change.locator('[name="confirmPassword"]').fill(nextPassword);
    await change.getByRole('button', { name: 'Update password' }).click();
    await expect(change.getByRole('status')).toContainText('Password updated');
    await expect(change.locator('[name="newPassword"]')).toHaveValue('');
    expect((await (await other.get('/api/auth/me')).json()).user).toBeNull();
    expect((await other.post('/api/auth/login', { headers, data: { email: nextEmail, password } })).status()).toBe(401);
    expect((await other.post('/api/auth/login', { headers, data: { email: nextEmail, password: nextPassword } })).status()).toBe(200);
    expect((await (await context.request.get('/api/auth/me')).json()).user.email).toBe(nextEmail);
  } finally { await other.dispose(); }
});
