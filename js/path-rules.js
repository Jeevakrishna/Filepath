/*
 * path-rules.js
 * Normalises extracted values into test-ready directories and files.
 *
 *  - normalises slash direction
 *  - maps U:\... into U:\TST2\... (exactly once)
 *  - applies the selected date to every extracted file name
 *      %1                -> replaced with the formatted date
 *      %TODAY% / {DATE}  -> replaced with the formatted date
 *      otherwise         -> date inserted before the extension
 *  - leaves directory names untouched
 *  - classifies files vs directories
 *  - derives parent directories for files
 *  - deduplicates paths (case-insensitive, matching Windows behaviour)
 */
(function (global) {
  'use strict';

  var TEST_ROOT = 'U:\\TST2\\';
  var TEST_ROOT_RE = /^U:\\TST2(\\|$)/i;
  var U_DRIVE_RE = /^U:\\/i;
  /* Every generated path must live under U:\TST2\, D:\ or S:\ */
  var TEST_PATH_RE = /^(U:\\TST2\\|[DS]:\\)/i;
  /* Documented date placeholders supported by a separate rule. */
  var PLACEHOLDER_RE = /%TODAY%|\{DATE\}/i;
  /* %1, but not %10 / %11 (positional parameters beyond the first). */
  var PARAM_RE = /%1(?!\d)/;
  var PARAM_GLOBAL_RE = /%1(?!\d)/g;

  function normalizeSlashes(value) {
    var out = String(value).replace(/\//g, '\\');
    var prefix = '';
    if (out.charAt(0) === '\\' && out.charAt(1) === '\\') {
      prefix = '\\\\';
      out = out.slice(2);
    } else if (out.charAt(0) === '\\') {
      prefix = '\\';
      out = out.slice(1);
    }
    out = out.replace(/\\{2,}/g, '\\');
    return prefix + out;
  }

  function stripTrailingSeparator(value) {
    if (/^[A-Za-z]:\\$/.test(value)) { return value; }
    return value.replace(/\\+$/, '');
  }

  /* Map the U: drive root into the test root, never adding TST2 twice. */
  function mapUDrive(value) {
    var norm = normalizeSlashes(value);
    if (U_DRIVE_RE.test(norm)) {
      if (TEST_ROOT_RE.test(norm)) { return norm; }
      return TEST_ROOT + norm.slice(3);
    }
    return norm;
  }

  function isMapped(value) {
    return U_DRIVE_RE.test(normalizeSlashes(value));
  }

  /* True only for paths that are allowed in the generated test script. */
  function isTestPath(path) {
    return TEST_PATH_RE.test(path);
  }

  /*
   * Classify a normalised path as 'file' or 'dir'.
   * A trailing backslash means a directory; otherwise the argument is a file
   * (a file may legitimately have no extension, e.g. "OM_DUMMY_S2B").
   */
  function classifyPath(path, dirHint, hadTrailingSeparator) {
    if (dirHint || hadTrailingSeparator) { return 'dir'; }
    return 'file';
  }

  function parentDirectory(path) {
    var norm = stripTrailingSeparator(path);
    var idx = norm.lastIndexOf('\\');
    if (idx <= 2) { return norm.slice(0, idx + 1) || norm; }
    return norm.slice(0, idx);
  }

  function basename(path) {
    var norm = stripTrailingSeparator(path);
    var idx = norm.lastIndexOf('\\');
    return idx === -1 ? norm : norm.slice(idx + 1);
  }

  function getExtension(name) {
    var dot = name.lastIndexOf('.');
    return dot <= 0 ? '' : name.slice(dot);
  }

  function countOccurrences(haystack, needle) {
    if (!needle) { return 0; }
    var count = 0;
    var pos = 0;
    while (true) {
      var found = haystack.indexOf(needle, pos);
      if (found === -1) { return count; }
      count++;
      pos = found + needle.length;
    }
  }

  /* How many times the date should appear after transformation (Rule 4). */
  function countDatePlaceholders(name) {
    var params = name.match(PARAM_GLOBAL_RE);
    var today = name.match(/%TODAY%/gi);
    var date = name.match(/\{DATE\}/gi);
    return (params ? params.length : 0) +
           (today ? today.length : 0) +
           (date ? date.length : 0);
  }

  /*
   * Rule 1 / Rule 2 / Rule 4: apply the date to a file name only.
   * Once a placeholder has been resolved no extra date is appended.
   */
  function applyDateToFileName(name, formattedDate) {
    if (PARAM_RE.test(name)) {
      return name.replace(PARAM_GLOBAL_RE, formattedDate);
    }
    if (PLACEHOLDER_RE.test(name)) {
      return DateFormat.resolvePlaceholders(name, formattedDate);
    }
    var dot = name.lastIndexOf('.');
    if (dot > 0) {
      return name.slice(0, dot) + formattedDate + name.slice(dot);
    }
    return name + formattedDate;
  }

  /* Apply the date transformation to the file name part of a full path. */
  function applyDateToFile(path, formattedDate) {
    var idx = path.lastIndexOf('\\');
    if (idx === -1) { return applyDateToFileName(path, formattedDate); }
    return path.slice(0, idx + 1) +
      applyDateToFileName(path.slice(idx + 1), formattedDate);
  }

  /*
   * Build the review model from parsed items.
   * items      : [{ value, dirHint, lineNo }]
   * options    : { format, formattedDate, sourceFileName, formatLabel }
   */
  function build(items, options) {
    var formattedDate = options.formattedDate;
    var dirSeen = {};
    var fileSeen = {};
    var directories = [];
    var files = [];
    var mappings = [];
    var checks = {
      pathsUnderTestRoots: true,
      noUnapprovedDrives: true,
      dateAppliedOnce: true,
      extensionsPreserved: true,
      directoriesUnchanged: true,
      noParamTokensInFileNames: true
    };

    function addDir(path) {
      var key = path.toLowerCase();
      if (dirSeen[key]) { return; }
      dirSeen[key] = true;
      directories.push(path);
    }

    function addFile(path) {
      var key = path.toLowerCase();
      if (fileSeen[key]) { return; }
      fileSeen[key] = true;
      files.push(path);
    }

    (items || []).forEach(function (item) {
      var normalized = normalizeSlashes(item.value);
      var hadTrailing = /\\$/.test(normalized) && normalized.length > 3;
      var plain = stripTrailingSeparator(normalized);
      var mapped = stripTrailingSeparator(mapUDrive(plain));

      if (isMapped(plain) && mapped.toLowerCase() !== plain.toLowerCase()) {
        mappings.push({ from: plain, to: mapped });
      }

      if (!isTestPath(mapped)) {
        checks.pathsUnderTestRoots = false;
        checks.noUnapprovedDrives = false;
        return;
      }

      if (classifyPath(mapped, item.dirHint, hadTrailing) === 'file') {
        var originalName = basename(mapped);
        var finalPath = applyDateToFile(mapped, formattedDate);
        var finalName = basename(finalPath);

        /* Rule 1/2/4: the date appears once per placeholder, or once when appended. */
        var expectedCount = countDatePlaceholders(originalName) || 1;
        if (countOccurrences(finalName, formattedDate) !== expectedCount) {
          checks.dateAppliedOnce = false;
        }
        if (getExtension(originalName) !== getExtension(finalName)) {
          checks.extensionsPreserved = false;
        }
        if (PARAM_RE.test(finalName)) {
          checks.noParamTokensInFileNames = false;
        }
        if (parentDirectory(mapped) !== parentDirectory(finalPath)) {
          checks.directoriesUnchanged = false;
        }

        addFile(finalPath);
        addDir(parentDirectory(finalPath));
      } else {
        /* Rule 3 / Rule 4: the directory name itself is never modified (no date). */
        if (basename(mapped) !== basename(plain)) { checks.directoriesUnchanged = false; }
        addDir(mapped);
      }
    });

    /* Create shallow directories first so parents precede their children. */
    directories.sort(function (a, b) { return a.length - b.length; });

    return {
      selectedFormat: options.format,
      formatLabel: options.formatLabel,
      formattedDate: formattedDate,
      sourceFileName: options.sourceFileName,
      directories: directories,
      files: files,
      uDriveMappings: mappings,
      checks: checks
    };
  }

  global.PathRules = {
    TEST_ROOT: TEST_ROOT,
    normalizeSlashes: normalizeSlashes,
    mapUDrive: mapUDrive,
    isTestPath: isTestPath,
    classifyPath: classifyPath,
    parentDirectory: parentDirectory,
    applyDateToFileName: applyDateToFileName,
    build: build
  };
})(window);
