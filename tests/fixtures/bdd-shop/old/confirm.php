<?php
require __DIR__ . '/lib.php';
$cart = load('cart.json', []);
$stock = load('stock.json', []);
foreach ($cart as $it) {
  if (isset($stock[$it['name']]) && $stock[$it['name']] < $it['qty']) {
    header('Location: cart.php?short=' . urlencode($it['name']) . '&left=' . $stock[$it['name']]);
    exit;
  }
}
$sub = subtotal($cart); $ship = shipping($sub);
page('注文確認', items_table($cart)
  . '<table><tr><th>小計</th><td>' . yen($sub) . '</td></tr><tr><th>送料</th><td>' . yen($ship) . '</td></tr><tr><th>合計</th><td>' . yen($sub + $ship) . '</td></tr></table>'
  . '<form action="complete.php" method="post"><input type="submit" value="注文を確定する"></form>');
