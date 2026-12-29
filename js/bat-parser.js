/*
 * bat-parser.js
 * Line-by-line analysis of an uploaded batch script.
 *
 * The uploaded script is treated as untrusted text. It is never executed,
 * evaluated, or passed to any shell. No eval / Function / child process is used.
 */
(function (global) {
  'use strict';

  /* Commands that carry no test data paths we should create. */
  var IGNORED_COMMANDS = {
    rem: true, echo: true, set: true, setlocal: true, endlocal: true,
    title: true, pause: true, cls: true, color: true, goto: true, shift: true,
    pushd: true, popd: true, exit: true, verify: true, break: true,
    prompt: true, path: true, cd: true, chdir: true, assoc: true, ftype: true,
    time: true, date: true, whoami: true, ver: true, vol: true, start: true
  };

  /* Commands whose non-switch arguments are directory paths to create. */
  var DIRECTORY_COMMANDS = { mkdir: true, md: true };

  /* Characters that separate tokens when they are not inside a quoted string. */
  var DELIMITER_RE = /[\s()&|<>;=,]/;

  function isIgnoredCommand(cmd) { return IGNORED_COMMANDS[cmd] === true; }
  function isDirectoryCommand(cmd) { return DIRECTORY_COMMANDS[cmd] === true; }

  /* Split a line into tokens, keeping quoted strings (and their spaces) intact. */
  function tokenize(line) {
    var tokens = [];
    var current = '';
    var inQuote = false;
    var started = false;

    for (var i = 0; i < line.length; i++) {
      var ch = line.charAt(i);

      if (ch === '"') {
        inQuote = !inQuote;
        continue;
      }
      if (!inQuote && DELIMITER_RE.test(ch)) {
        if (started) { tokens.push(current); current = ''; started = false; }
        continue;
      }
      current += ch;
      started = true;
    }
    if (started) { tokens.push(current); }
    return tokens;
  }

  /* Only these drives are extracted. Every other drive (C:, E:, F:, ...) is ignored. */
  var ALLOWED_DRIVE_RE = /^[UDS]:[\\\/]/i;

  function isAbsoluteWindowsPath(value) {
    return /^[A-Za-z]:[\\\/]/.test(value) || /^\\\\/.test(value);
  }

  function isAllowedDrive(value) {
    return ALLOWED_DRIVE_RE.test(value);
  }

  function isSwitch(value) {
    return /^[/-]/.test(value) && !isAbsoluteWindowsPath(value);
  }

  /* Detect batch variables we cannot safely resolve (%1, %VAR%, !VAR!). */
  function hasUnresolvedVariable(value) {
    var withoutPlaceholders = value.replace(/%TODAY%/gi, '');
    return /%[^%\s]*%/.test(withoutPlaceholders) ||
           /%[0-9*]/.test(withoutPlaceholders) ||
           /![^!\s]+!/.test(withoutPlaceholders);
  }

  function looksLikeRelativePath(value) {
    return /[\\\/]/.test(value) || /^\.\.?$/.test(value);
  }

  function addWarning(result, lineNo, rawLine, message) {
    result.warnings.push({
      lineNo: lineNo,
      line: String(rawLine || '').trim(),
      message: message
    });
  }

  function indexOfToken(tokens, word) {
    for (var i = 0; i < tokens.length; i++) {
      if (tokens[i].toLowerCase() === word) { return i; }
    }
    return -1;
  }

  /*
   * Determine the argument tokens that may describe data files or directories.
   * CALL helper executables are explicitly excluded.
   * Each candidate is { value, dirHint }.
   */
  function candidateTokens(tokens) {
    var cmd = tokens[0].toLowerCase();

    if (cmd === 'call') {
      /* tokens[1] is the helper batch executable - never a test data file. */
      return wrap(tokens.slice(2), false);
    }
    if (cmd === 'if') {
      var existIdx = indexOfToken(tokens, 'exist');
      if (existIdx !== -1 && tokens[existIdx + 1]) {
        /* The path tested by IF EXIST, plus any path inside the block body. */
        return ifCandidates(tokens.slice(existIdx + 1));
      }
      /* No IF EXIST: only worth flagging when the line actually contains a path. */
      for (var i = 1; i < tokens.length; i++) {
        if (isAllowedDrive(tokens[i])) { return null; }
      }
      return [];
    }
    return wrap(tokens.slice(1), isDirectoryCommand(cmd));
  }

  function wrap(values, dirHint) {
    return values.map(function (value) {
      return { value: value, dirHint: dirHint };
    });
  }

  /*
   * IF body: the path tested by IF EXIST, and the argument of a MKDIR/MD in the
   * body, describe directories. This keeps the common
   * "if not exist <dir> mkdir <dir>" idiom from being created as a file.
   */
  function ifCandidates(body) {
    var dirIdx = -1;
    for (var i = 0; i < body.length; i++) {
      if (isDirectoryCommand(body[i].toLowerCase())) { dirIdx = i; break; }
    }
    return body.map(function (value, i) {
      if (isDirectoryCommand(value.toLowerCase())) {
        return { value: value, dirHint: false };
      }
      var dirHint = false;
      if (i === 0) {
        dirHint = dirIdx !== -1;             /* tested path is the folder created */
      } else if (dirIdx !== -1 && i > dirIdx) {
        dirHint = true;                      /* argument of MKDIR / MD */
      }
      return { value: value, dirHint: dirHint };
    });
  }

  function parse(text) {
    var result = { items: [], warnings: [] };
    if (!text) { return result; }

    var lines = String(text).split(/\r\n|\r|\n/);

    for (var i = 0; i < lines.length; i++) {
      var rawLine = lines[i];
      var lineNo = i + 1;
      var trimmed = rawLine.trim();

      if (trimmed === '') { continue; }
      if (trimmed.indexOf('::') === 0) { continue; }        /* comment */
      if (trimmed.indexOf(':') === 0) { continue; }         /* label   */

      var line = trimmed;
      while (line.charAt(0) === '@') { line = line.slice(1); }
      if (line.trim() === '') { continue; }

      var tokens = tokenize(line);
      if (tokens.length === 0) { continue; }

      var cmd = tokens[0].toLowerCase();

      if (cmd === 'for') {
        addWarning(result, lineNo, rawLine,
          'FOR loop is not parsed automatically; paths inside it are not created.');
        continue;
      }
      if (isIgnoredCommand(cmd)) { continue; }

      var candidates = candidateTokens(tokens);
      if (candidates === null) {
        addWarning(result, lineNo, rawLine,
          'IF statement could not be parsed; no paths were extracted from this line.');
        continue;
      }

      for (var k = 0; k < candidates.length; k++) {
        var candidate = candidates[k];
        var value = candidate.value;
        if (!value || value === '') { continue; }
        if (isSwitch(value)) { continue; }

        if (isAbsoluteWindowsPath(value)) {
          /* Ignore every drive that is not explicitly listed (C:, E:, F:, ...) and UNC paths. */
          if (!isAllowedDrive(value)) { continue; }
          if (/[*?]/.test(value)) {
            addWarning(result, lineNo, rawLine, 'Wildcard path is not supported: ' + value);
            continue;
          }
          /*
           * Batch parameters (%1, %VAR%, !VAR!) are kept verbatim - only %TODAY% and
           * {DATE} are resolved later. Nothing here is replaced or invented.
           */
          result.items.push({
            value: value,
            command: cmd,
            dirHint: candidate.dirHint || isDirectoryCommand(cmd),
            lineNo: lineNo
          });
        } else if (looksLikeRelativePath(value)) {
          if (hasUnresolvedVariable(value)) {
            addWarning(result, lineNo, rawLine, 'Unresolved variable in argument: ' + value);
          } else {
            addWarning(result, lineNo, rawLine, 'Relative path is not supported: ' + value);
          }
        }
        /* Otherwise it is an ordinary argument (a word, a switch value, "nul"...) - ignore. */
      }
    }

    return result;
  }

  global.BatParser = {
    parse: parse,
    tokenize: tokenize,
    isAbsoluteWindowsPath: isAbsoluteWindowsPath,
    isAllowedDrive: isAllowedDrive,
    hasUnresolvedVariable: hasUnresolvedVariable
  };
})(window);
