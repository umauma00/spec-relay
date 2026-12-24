# Step definitions

Each sentence of a scenario (前提・もし・ならば) is one step definition here.
Write them in `.mjs` files and import from `../support.mjs`:

```js
import { Given, When, Then, expect, at, adapter } from '../support.mjs';

When('注文確認へ進む', async ({ page }) => {
  await page.goto(at('/cart.php'));
  await page.getByRole('button', { name: '注文確認へ' }).click();
});
```

- Find elements the way a user does: `getByRole`, `getByLabel`, `getByText`.
  The old and the new system use different ids and classes.
- A ならば step checks something with the `expect` of `../support.mjs` (not
  one imported from `@playwright/test`, not `node:assert`): the kit counts
  its calls, and `bdd.mjs gaps` lists a ならば step that made none. A step
  that checks nothing proves nothing.
- What differs between the two systems goes in `adapters/`, never in an `if`
  on the side: what one feature needs in its own `adapters/old/<ID>.mjs` (and
  `adapters/new/<ID>.mjs`), what every feature needs in `adapters/old.mjs`.
  Steps call both as `adapter.<name>(...)`.
- What the system sends to an outside system (tests/bdd/stubs.json) is
  checked with `outside.calls('<name>')` and `outside.mails('<name>')` of
  `../support.mjs`; `outside.reply('<name>', { method, path, status, json })`
  sets a reply for this scenario only.
- For a date, use the kit's own step 「前提 今日は 2026年12月29日 である」
  (defined in support.mjs; it calls `setNow(date)` of the adapter) instead of
  writing one.
- For signing in, use the kit's own step 「前提 「営業担当」としてログインしている」
  (it calls `signIn({ page, context, user, secret })` of the adapter, which signs in
  the way design.md ログインの扱い says) instead of writing one.
