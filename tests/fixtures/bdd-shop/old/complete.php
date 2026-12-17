<?php
require __DIR__ . '/lib.php';
$cart = load('cart.json', []);
$sub = subtotal($cart); $total = $sub + shipping($sub);
$file = data_dir() . '/orders.csv';
$n = is_file($file) ? count(file($file, FILE_SKIP_EMPTY_LINES)) + 1 : 1;
$no = sprintf('A-%06d', $n);
file_put_contents($file, "$no,$total,受付\n", FILE_APPEND);
file_put_contents(data_dir() . '/cart.json', '[]');
tell_warehouse($no, $total);
// ISO-2022-JP, as many old PHP systems in Japan send it.
@mb_send_mail('member@example.com', 'ご注文ありがとうございます', "注文番号：$no\nお支払い金額：" . yen($total), 'From: shop@example.com');
page('注文完了', '<p>ご注文ありがとうございました。</p><p>注文番号：' . $no . '</p><p>お支払い金額：' . yen($total) . '</p><p>' . delivery_note(shop_now()) . '</p>');
