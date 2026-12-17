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
  on the side.
