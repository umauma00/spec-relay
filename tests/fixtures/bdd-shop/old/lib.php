<?php
// A tiny legacy shop: the stand-in for an old system in the kit's own tests.
// Its data lives in plain files under SHOP_DATA (cart.json, stock.json, orders.csv).
mb_internal_encoding('UTF-8');
mb_language('Japanese');
date_default_timezone_set('Asia/Tokyo');
function data_dir() { return getenv('SHOP_DATA') ?: __DIR__ . '/data'; }
function load($name, $default) { $f = data_dir() . '/' . $name; return is_file($f) ? json_decode(file_get_contents($f), true) : $default; }
function yen($n) { return number_format($n) . '円'; }
function h($s) { return htmlspecialchars($s, ENT_QUOTES, 'UTF-8'); }
function page($title, $body) {
  header('Content-Type: text/html; charset=UTF-8');
  echo '<!DOCTYPE html><html lang="ja"><head><meta charset="UTF-8"><title>' . h($title) . '</title>'
    . '<style>body{font-family:sans-serif;background:#e8e8e8;margin:0}.hd{background:#1f4f86;color:#fff;padding:6px 12px;font-weight:bold}'
    . '.main{margin:14px;background:#fff;border:1px solid #999;padding:12px}table{border-collapse:collapse}td,th{border:1px solid #889;padding:4px 8px}'
    . '.err{color:#c00;font-weight:bold;border:1px solid #c00;padding:6px;margin:6px 0}</style></head><body>'
    . '<div class="hd">受注管理システム</div><div class="main"><h1>' . h($title) . '</h1>' . $body . '</div></body></html>';
}
function items_table($cart) {
  $rows = '';
  foreach ($cart as $it) $rows .= '<tr><td>' . h($it['name']) . '</td><td>' . yen($it['price']) . '</td><td>' . $it['qty'] . '</td><td>' . yen($it['price'] * $it['qty']) . '</td></tr>';
  return '<table id="ctl00_grid"><tr><th>商品名</th><th>単価</th><th>数量</th><th>金額</th></tr>' . $rows . '</table>';
}
function subtotal($cart) { $s = 0; foreach ($cart as $it) $s += $it['price'] * $it['qty']; return $s; }
// The rule the scenarios check: 5,000 yen and over ships free.
function shipping($sub) { return $sub >= 5000 ? 0 : 500; }
// The date the shop thinks it is: clock.txt in its data folder when a test set
// one (the "setting the system reads" of the kit's date step), else now.
function shop_now() { $f = data_dir() . '/clock.txt'; return is_file($f) ? strtotime(trim(file_get_contents($f))) : time(); }
// Over the year end (December 29 to January 3) nothing ships.
function delivery_note($now) { $md = date('md', $now); return ($md >= '1229' || $md <= '0103') ? 'お届けは1月4日以降です' : 'お届けは3日後です'; }
// The warehouse is another system: a JSON call when its address is set.
function tell_warehouse($no, $total) {
  $url = getenv('SHOP_WAREHOUSE_URL');
  if (!$url) return;
  @file_get_contents($url . '/shipments', false, stream_context_create(['http' => ['method' => 'POST', 'header' => "Content-Type: application/json\r\n", 'content' => json_encode(['order' => $no, 'total' => $total], JSON_UNESCAPED_UNICODE), 'ignore_errors' => true, 'timeout' => 5]]));
}
