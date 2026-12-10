<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Mariner bench · heavy page</title>
</head>
<body>
  <main>
    <h1>Ledger and roster</h1>
    <p>The bench's heavy page: two tables of {{ $rows }} rows, about 25 ms of server render together.</p>
    @mariner('ledger', ['rows' => $rows, 'work' => $work], ['id' => 'ledger', 'ssr' => $ssr])
    @mariner('roster', ['rows' => $rows, 'work' => $work], ['id' => 'roster', 'ssr' => $ssr])
  </main>
</body>
</html>
