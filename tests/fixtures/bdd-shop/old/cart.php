<?php
require __DIR__ . '/lib.php';
$cart = load('cart.json', []);
$err = isset($_GET['short']) ? '<div class="err">在庫が不足しています（' . h($_GET['short']) . '：残り ' . (int)$_GET['left'] . '）</div>' : '';
page('カート', $err . items_table($cart) . '<form action="confirm.php" method="get"><input type="submit" value="注文確認へ"></form>');
