// The --reset command of the kit's own tests: empties the shop's data before
// each scenario, on the side being run (SPEC_RELAY_SIDE).
const fs = require('fs');
const path = require('path');
if (process.env.SPEC_RELAY_SIDE === 'old') {
  for (const name of ['cart.json', 'stock.json', 'orders.csv']) fs.rmSync(path.join(process.env.SHOP_OLD_DATA, name), { force: true });
} else {
  fs.rmSync(path.join(process.env.SHOP_NEW_DATA, 'state.json'), { force: true });
}
