<?php
/**
 * PlannedNotes text rules: how a lap's notes are joined and where they are cut. No database.
 */

declare(strict_types=1);

use RaceWorks\PlannedNotes;

// A lap holds 1000 characters (code points): one more is cut, typed or planned alike.
check(PlannedNotes::appendTyped(null, str_repeat('t', 1001)) === str_repeat('t', 1000), 'notes: 1001 typed characters on an empty lap store 1000');
check(PlannedNotes::foldPlanned('', str_repeat('🏁', 1001)) === str_repeat('🏁', 1000), 'notes: 1001 planned characters on an empty lap store 1000 (code points, not bytes)');
check(PlannedNotes::appendTyped(null, str_repeat('t', 1000)) === str_repeat('t', 1000), 'notes: exactly 1000 typed characters are kept whole');
