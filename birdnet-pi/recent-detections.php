<?php
/**
 * recent-detections.php — minimal JSON detections endpoint for BirdNET-Pi.
 *
 * Part of the birdnet-flock add-on. The Nachtzuster BirdNET-Pi fork ships no JSON
 * detections API, so the illustration worker reads from this tiny shim instead. It reuses BirdNET-Pi's
 * own read-only database handle (get_db() from scripts/common.php) and returns the
 * detections from the last N hours.
 *
 * INSTALL:
 *   1. Copy this file into BirdNET-Pi's Caddy WEB ROOT — the `root *` path in
 *      /etc/caddy/Caddyfile (find it with:  grep -E '^\s*root ' /etc/caddy/Caddyfile).
 *      It's usually the "Extracted" dir, e.g. ~/BirdSongs/Extracted/recent-detections.php.
 *      Do NOT put it in ~/BirdNET-Pi/scripts — Caddy serves the web root, and its
 *      php_fastcgi falls back to index.php (the homepage) for files it can't find there.
 *   2. It is then reachable at:  https://<your-station>/recent-detections.php?hours=24
 *   3. (Recommended) set BIRD_DETECTOR_TOKEN below and pass it from the worker via
 *      BIRD_DETECTOR_AUTH="X-Birds-Token: <token>" so the feed isn't wide open.
 *
 * SECURITY: read-only query, integer-clamped window, optional shared-secret token.
 */

// Locate BirdNET-Pi's common.php whether this file is dropped in the web root or
// in the scripts/ dir (BirdNET-Pi serves scripts/*.php at the URL root and runs
// with the app root as CWD, like todays_detections.php does).
$__common = null;
foreach (['scripts/common.php', __DIR__ . '/common.php', __DIR__ . '/scripts/common.php', dirname(__DIR__) . '/scripts/common.php'] as $__p) {
  if (file_exists($__p)) { $__common = $__p; break; }
}
if ($__common === null) {
  http_response_code(500);
  header('Content-Type: application/json');
  echo json_encode(['error' => 'could not locate BirdNET-Pi scripts/common.php']);
  exit;
}
require_once($__common);

// --- optional shared-secret gate ---------------------------------------------
// The installer's --token option writes config.php beside the real copy of this
// file (outside the web root; __DIR__ follows the symlink). An environment
// variable set for PHP-FPM works too.
$BIRD_DETECTOR_TOKEN = getenv('BIRD_DETECTOR_TOKEN') ?: '';
if ($BIRD_DETECTOR_TOKEN === '' && is_file(__DIR__ . '/config.php')) {
  $flockConfig = include __DIR__ . '/config.php';
  if (is_array($flockConfig) && !empty($flockConfig['token'])) $BIRD_DETECTOR_TOKEN = (string) $flockConfig['token'];
}
if ($BIRD_DETECTOR_TOKEN !== '') {
  $provided = $_SERVER['HTTP_X_BIRDS_TOKEN'] ?? '';
  if (!hash_equals($BIRD_DETECTOR_TOKEN, $provided)) {
    http_response_code(401);
    header('Content-Type: application/json');
    echo json_encode(['error' => 'unauthorized']);
    exit;
  }
}

$db = get_db();

// --- all-time distinct species (for one-off backfill: ?all=1) -----------------
if (isset($_GET['all'])) {
  $stmt = $db->prepare(
    "SELECT Com_Name, Sci_Name, MAX(Confidence) AS Confidence,
            MAX(Date || 'T' || Time) AS detectedAt
     FROM detections GROUP BY Com_Name ORDER BY Com_Name"
  );
  $result = $stmt->execute();
  $species = [];
  while ($row = $result->fetchArray(SQLITE3_ASSOC)) {
    $species[] = [
      'commonName'     => $row['Com_Name'],
      'scientificName' => $row['Sci_Name'],
      'confidence'     => isset($row['Confidence']) ? (float) $row['Confidence'] : null,
      'detectedAt'     => $row['detectedAt'],
    ];
  }
  header('Content-Type: application/json');
  echo json_encode(['generatedAt' => gmdate('c'), 'mode' => 'all', 'detections' => $species]);
  exit;
}

// --- rolling window (clamped 1..168 hours) -----------------------------------
$hours = isset($_GET['hours']) ? (int) $_GET['hours'] : 24;
if ($hours < 1) $hours = 1;
if ($hours > 168) $hours = 168;
$stmt = $db->prepare(
  "SELECT Com_Name, Sci_Name, Confidence, Date, Time
   FROM detections
   WHERE datetime(Date || ' ' || Time) >= datetime('now', 'localtime', :window)
   ORDER BY Date DESC, Time DESC
   LIMIT 5000"
);
$stmt->bindValue(':window', "-{$hours} hours");
$result = $stmt->execute();

$detections = [];
while ($row = $result->fetchArray(SQLITE3_ASSOC)) {
  $detections[] = [
    'commonName'     => $row['Com_Name'],
    'scientificName' => $row['Sci_Name'],
    'confidence'     => isset($row['Confidence']) ? (float) $row['Confidence'] : null,
    'detectedAt'     => $row['Date'] . 'T' . $row['Time'],
  ];
}

header('Content-Type: application/json');
header('Cache-Control: public, max-age=300'); // 5 min; the worker only runs hourly
echo json_encode([
  'generatedAt' => gmdate('c'),
  'windowHours' => $hours,
  'detections'  => $detections,
]);
