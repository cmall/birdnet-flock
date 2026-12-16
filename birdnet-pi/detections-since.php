<?php
/**
 * detections-since.php — cursor-based JSON detections endpoint for BirdNET-Pi.
 *
 * Part of the birdnet-flock add-on. Used by the collector (src/collector). Unlike
 * recent-detections.php (a rolling time window), this returns every row AFTER a
 * given SQLite rowid, oldest first, so the collector can pick up exactly where it
 * left off and backfill after an outage. The `detections` table has no id column,
 * so SQLite's implicit rowid is the cursor.
 *
 *   GET /detections-since.php?since=<rowid>&limit=<n>
 *
 *   {
 *     "apiVersion": 1,
 *     "generatedAt": "2026-12-14T05:00:00+00:00",
 *     "since": 1200, "limit": 1000, "count": 2, "hasMore": false,
 *     "maxRowid": 1202,
 *     "rows": [
 *       {"rowid": 1201, "Date": "2026-12-13", "Time": "07:42:10",
 *        "Com_Name": "Steller's Jay", "Sci_Name": "Cyanocitta stelleri",
 *        "Confidence": 0.91, "File_Name": "Stellers_Jay-91-2026-12-13-birdnet-07:42:10.mp3"}
 *     ]
 *   }
 *
 * INSTALL: run ./install.sh from this folder on the Pi. It keeps this file
 * OUTSIDE the BirdNET-Pi git checkout (so an update can't remove it) and links it
 * into Caddy's web root. By hand, that is:
 *   mkdir -p ~/birdnet-flock
 *   cp detections-since.php ~/birdnet-flock/
 *   ln -s ~/birdnet-flock/detections-since.php ~/BirdSongs/Extracted/detections-since.php
 * (~/BirdSongs/Extracted is Caddy's web root: grep -E '^\s*root ' /etc/caddy/Caddyfile)
 *
 * SECURITY: the database is opened read-only, every value is a bound parameter,
 * since/limit are integer-clamped, and an optional shared-secret token can be
 * required (same X-Birds-Token header as recent-detections.php). It has its own
 * real path so a Cloudflare Access rule can match it.
 */

header('Content-Type: application/json');
header('Cache-Control: no-store');

function fail(int $code, string $message): void {
  http_response_code($code);
  echo json_encode(['error' => $message]);
  exit;
}

// --- optional shared-secret gate ---------------------------------------------
// The installer's --token option writes config.php beside the real copy of this
// file (outside the web root; __DIR__ follows the symlink). An environment
// variable set for PHP-FPM works too.
$token = getenv('BIRD_DETECTOR_TOKEN') ?: '';
if ($token === '' && is_file(__DIR__ . '/config.php')) {
  $flockConfig = include __DIR__ . '/config.php';
  if (is_array($flockConfig) && !empty($flockConfig['token'])) $token = (string) $flockConfig['token'];
}
if ($token !== '') {
  $provided = $_SERVER['HTTP_X_BIRDS_TOKEN'] ?? '';
  if (!hash_equals($token, $provided)) fail(401, 'unauthorized');
}

// --- locate birds.db ----------------------------------------------------------
// This file is normally a symlink in the web root, so __DIR__ is not useful.
// BirdNET-Pi's web root has a `scripts` link to ~/BirdNET-Pi/scripts.
$candidates = array_filter([
  getenv('BIRDS_DB') ?: null,
  ($_SERVER['DOCUMENT_ROOT'] ?? '') . '/scripts/birds.db',
  'scripts/birds.db',
  dirname($_SERVER['SCRIPT_FILENAME'] ?? '') . '/scripts/birds.db',
]);
foreach (glob('/home/*/BirdNET-Pi/scripts/birds.db') ?: [] as $g) $candidates[] = $g;

$dbPath = null;
foreach ($candidates as $c) {
  if (is_file($c)) { $dbPath = $c; break; }
}
if ($dbPath === null) fail(500, 'could not locate birds.db');

try {
  $db = new SQLite3($dbPath, SQLITE3_OPEN_READONLY);
  $db->busyTimeout(2000);
} catch (Exception $e) {
  fail(500, 'could not open birds.db');
}

// --- parameters (integer-clamped) ---------------------------------------------
$since = isset($_GET['since']) ? (int) $_GET['since'] : 0;
if ($since < 0) $since = 0;
$limit = isset($_GET['limit']) ? (int) $_GET['limit'] : 1000;
if ($limit < 1) $limit = 1;
if ($limit > 5000) $limit = 5000;

$stmt = $db->prepare(
  'SELECT rowid AS rowid, Date, Time, Com_Name, Sci_Name, Confidence, File_Name
   FROM detections
   WHERE rowid > :since
   ORDER BY rowid ASC
   LIMIT :limit'
);
$stmt->bindValue(':since', $since, SQLITE3_INTEGER);
$stmt->bindValue(':limit', $limit, SQLITE3_INTEGER);
$result = $stmt->execute();
if ($result === false) fail(500, 'query failed');

$rows = [];
while ($row = $result->fetchArray(SQLITE3_ASSOC)) {
  $rows[] = [
    'rowid'      => (int) $row['rowid'],
    'Date'       => $row['Date'],
    'Time'       => $row['Time'],
    'Com_Name'   => $row['Com_Name'],
    'Sci_Name'   => $row['Sci_Name'],
    'Confidence' => isset($row['Confidence']) ? (float) $row['Confidence'] : null,
    'File_Name'  => $row['File_Name'],
  ];
}

$maxRowid = (int) $db->querySingle('SELECT COALESCE(MAX(rowid), 0) FROM detections');

echo json_encode([
  'apiVersion'  => 1,
  'generatedAt' => gmdate('c'),
  'since'       => $since,
  'limit'       => $limit,
  'count'       => count($rows),
  'hasMore'     => count($rows) === $limit,
  'maxRowid'    => $maxRowid,
  'rows'        => $rows,
]);
