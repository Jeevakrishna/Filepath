/*
 * app.js
 * Orchestrates the two-step user flow:
 *   1. pick a date format
 *   2. upload a script -> parse -> review -> generate + download
 */
(function (global) {
  'use strict';

  var OUTPUT_FILENAME = 'create-test-paths.ps1';

  var els = {};
  var selectedFormatId = 'ymd';
  var sourceText = null;
  var sourceFileName = '';
  var currentModel = null;
  var generatedText = null;

  function $(id) { return document.getElementById(id); }

  function escapeHtml(value) {
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function setStatus(message, kind) {
    els.status.textContent = message || '';
    els.status.className = 'status' + (kind ? ' ' + kind : '');
  }

  /* ---------- step 1: date formats ---------- */

  function renderFormats() {
    var host = els.dateFormats;
    host.innerHTML = '';

    DateFormat.FORMATS.forEach(function (fmt) {
      var id = 'fmt-' + fmt.id;

      var label = document.createElement('label');
      label.className = 'date-option';
      label.setAttribute('for', id);

      var input = document.createElement('input');
      input.type = 'radio';
      input.name = 'dateFormat';
      input.id = id;
      input.value = fmt.id;
      input.checked = fmt.id === selectedFormatId;
      input.addEventListener('change', function () {
        selectedFormatId = fmt.id;
        refresh();
      });

      var text = document.createElement('span');
      text.className = 'date-option-text';
      text.innerHTML =
        '<strong>' + escapeHtml(fmt.label) + '</strong>' +
        '<span class="pattern">' + escapeHtml(fmt.pattern) + '</span>';

      label.appendChild(input);
      label.appendChild(text);
      host.appendChild(label);
    });
  }

  /* ---------- step 2: read + analyse ---------- */

  function readFileText(file) {
    if (typeof file.text === 'function') { return file.text(); }
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () { resolve(String(reader.result)); };
      reader.onerror = function () { reject(reader.error); };
      reader.readAsText(file);
    });
  }

  function onFileChosen() {
    var file = els.batFile.files && els.batFile.files[0];
    if (!file) { return; }

    els.fileName.textContent = file.name;
    els.generateBtn.disabled = true;
    hidePanels();
    setStatus('Reading and analysing ' + file.name + '...');

    readFileText(file)
      .then(function (text) {
        sourceText = text;
        sourceFileName = file.name;
        refresh();
      })
      .catch(function (err) {
        sourceText = null;
        sourceFileName = '';
        setStatus('Could not read the file: ' + (err && err.message ? err.message : err), 'error');
      });
  }

  /* Re-run analysis with the currently selected date format. */
  function refresh() {
    if (sourceText === null) { return; }

    /* A changed format invalidates any previously generated script. */
    els.outputPanel.classList.add('hidden');
    generatedText = null;

    var fmt = DateFormat.getFormatById(selectedFormatId);
    var formattedDate = DateFormat.format(fmt.pattern, new Date());

    var parsed = BatParser.parse(sourceText);
    var model = PathRules.build(parsed.items, {
      format: fmt.pattern,
      formatLabel: fmt.label,
      formattedDate: formattedDate,
      sourceFileName: sourceFileName
    });

    currentModel = model;

    renderSummary(model, parsed);
    renderWarnings(parsed.warnings);
    renderValidation(model, parsed);
    renderReview(model);

    var total = model.directories.length + model.files.length;
    els.generateBtn.disabled = total === 0;

    if (total === 0) {
      setStatus('No test paths were found in this file. Review the warnings above.', 'error');
    } else {
      setStatus('Analysis complete. Review the paths, then generate the .ps1 script.', 'ok');
    }
  }

  function hidePanels() {
    els.summary.classList.add('hidden');
    els.warnings.classList.add('hidden');
    els.validation.classList.add('hidden');
    els.review.classList.add('hidden');
    els.outputPanel.classList.add('hidden');
    generatedText = null;
  }

  function renderSummary(model, parsed) {
    var html = '';
    html += '<dl>';
    html += '<dt>Uploaded file</dt><dd>' + escapeHtml(model.sourceFileName) + '</dd>';
    html += '<dt>Date format</dt><dd>' + escapeHtml(model.formatLabel) +
      ' &nbsp;<code>' + escapeHtml(model.selectedFormat) + '</code></dd>';
    html += '<dt>Resolved date</dt><dd><code>' + escapeHtml(model.formattedDate) + '</code></dd>';
    html += '</dl>';
    html += '<div class="counts">';
    html += '<div><b>' + model.directories.length + '</b>directories to create</div>';
    html += '<div><b>' + model.files.length + '</b>files to create</div>';
    html += '<div><b>' + parsed.warnings.length + '</b>warnings</div>';
    html += '</div>';
    els.summary.innerHTML = html;
    els.summary.classList.remove('hidden');
  }

  function renderWarnings(warnings) {
    if (!warnings || warnings.length === 0) {
      els.warnings.classList.add('hidden');
      els.warnings.innerHTML = '';
      return;
    }

    var html = '<h3>Warnings and skipped lines</h3><ul>';
    warnings.forEach(function (w) {
      html += '<li><span class="loc">line ' + w.lineNo + '</span> &mdash; ' +
        escapeHtml(w.message) +
        (w.line ? '<br><span class="loc">' + escapeHtml(w.line) + '</span>' : '') +
        '</li>';
    });
    html += '</ul>';
    els.warnings.innerHTML = html;
    els.warnings.classList.remove('hidden');
  }

  /* Confirm the strict extraction + date rules before the output can be generated. */
  function collectValidation(model, parsed) {
    var all = model.directories.concat(model.files);
    var checks = model.checks || {};

    /* 5. Every extracted path uses U:\TST2\, D:\ or S:\ (U: never left unmapped). */
    var underTestRoots = checks.pathsUnderTestRoots !== false && all.every(function (p) {
      return /^(U:\\TST2\\|[DS]:\\)/i.test(p);
    });

    /* 6. No path from an unapproved drive (C:, E:, F:, ...) survives. */
    var noOtherDrives = checks.noUnapprovedDrives !== false && all.every(function (p) {
      return !/^[A-Za-z]:\\/.test(p) || /^[UDS]:\\/i.test(p);
    });

    var lines = String(sourceText || '').split(/\r\n|\r|\n/);

    /* 7a. Commented lines beginning with :: are never parsed as data paths. */
    var commentFree = parsed.items.every(function (it) {
      return (lines[it.lineNo - 1] || '').trim().indexOf('::') !== 0;
    });

    /* 7b. The helper executable right after CALL is never turned into a path. */
    var helperFree = true;
    lines.forEach(function (raw) {
      var text = raw.trim().replace(/^@+/, '');
      var tokens = BatParser.tokenize(text);
      if (tokens.length && tokens[0].toLowerCase() === 'call' && tokens[1]) {
        var helper = PathRules.normalizeSlashes(tokens[1]).replace(/\\+$/, '').toLowerCase();
        if (all.some(function (p) { return p.toLowerCase() === helper; })) {
          helperFree = false;
        }
      }
    });

    return [
      { ok: checks.dateAppliedOnce !== false, label: 'Every file name contains the selected date exactly once' },
      { ok: checks.directoriesUnchanged !== false, label: 'Directory names remain unchanged' },
      { ok: checks.extensionsPreserved !== false, label: 'File extensions remain unchanged' },
      { ok: checks.noParamTokensInFileNames !== false, label: 'Every %1 placeholder has been replaced in file names' },
      { ok: underTestRoots, label: 'Every extracted path starts with U:\\TST2\\, D:\\ or S:\\' },
      { ok: noOtherDrives, label: 'No paths from other drives (C:, E:, F:, ...) are included' },
      { ok: commentFree && helperFree, label: 'Commented lines (::) and CALL helper executables are excluded' }
    ];
  }

  function renderValidation(model, parsed) {
    var html = '<h3>Final validation</h3><ul>';
    collectValidation(model, parsed).forEach(function (check) {
      html += '<li><span class="' + (check.ok ? 'yes' : 'no') + '">' +
        (check.ok ? '&#10003;' : '&#10007;') + '</span> ' + escapeHtml(check.label) + '</li>';
    });
    html += '</ul>';
    els.validation.innerHTML = html;
    els.validation.classList.remove('hidden');
  }

  function renderReview(model) {
    var html = '<h3>Extracted paths (after test-root mapping)</h3>';

    if (model.uDriveMappings.length) {
      html += '<h4>U: drive mapped to ' + escapeHtml(PathRules.TEST_ROOT) + '</h4><ul>';
      model.uDriveMappings.forEach(function (m) {
        html += '<li>' + escapeHtml(m.from) + ' &rarr; <span class="mapped">' +
          escapeHtml(m.to) + '</span></li>';
      });
      html += '</ul>';
    }

    html += '<h4>Directories (' + model.directories.length + ')</h4>';
    html += '<ul>';
    model.directories.forEach(function (d) {
      html += '<li>' + escapeHtml(d) + '</li>';
    });
    if (!model.directories.length) { html += '<li>(none)</li>'; }
    html += '</ul>';

    html += '<h4>Files (' + model.files.length + ')</h4>';
    html += '<ul>';
    model.files.forEach(function (f) {
      html += '<li>' + escapeHtml(f) + '</li>';
    });
    if (!model.files.length) { html += '<li>(none)</li>'; }
    html += '</ul>';

    els.review.innerHTML = html;
    els.review.classList.remove('hidden');
  }

  /* ---------- generate + download + copy ---------- */

  function onGenerate() {
    if (!currentModel) { return; }

    var fmt = DateFormat.getFormatById(selectedFormatId);
    var text = Ps1Generator.generate({
      sourceFileName: currentModel.sourceFileName,
      formatPattern: fmt.pattern,
      formatLabel: fmt.label,
      generatedAt: DateFormat.timestamp(new Date()),
      directories: currentModel.directories,
      files: currentModel.files
    });

    generatedText = text;
    renderOutput(text);
    setStatus('Script generated. Review it below, then download or copy it.', 'ok');
  }

  function renderOutput(text) {
    els.scriptPreview.textContent = text;
    els.outputPanel.classList.remove('hidden');
    els.copyStatus.textContent = '';
    els.copyStatus.className = 'copy-status';
  }

  function onDownload() {
    if (!generatedText) { return; }
    download(generatedText, OUTPUT_FILENAME);
    setStatus('Downloaded ' + OUTPUT_FILENAME + '. Run it in your test environment.', 'ok');
  }

  function onCopy() {
    if (!generatedText) { return; }

    function done() {
      els.copyStatus.textContent = 'Copied successfully!';
      els.copyStatus.className = 'copy-status ok';
    }
    function failed(err) {
      els.copyStatus.textContent = 'Copy failed: ' + (err && err.message ? err.message : err);
      els.copyStatus.className = 'copy-status error';
    }

    /* Clipboard API needs a secure context; fall back to a selection copy. */
    if (global.navigator && navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(generatedText).then(done, function () {
        fallbackCopy(generatedText) ? done() : failed('clipboard unavailable');
      });
    } else {
      fallbackCopy(generatedText) ? done() : failed('clipboard unavailable');
    }
  }

  function fallbackCopy(text) {
    var area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.top = '-1000px';
    document.body.appendChild(area);
    area.select();
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    document.body.removeChild(area);
    return ok;
  }

  function download(text, filename) {
    var blob = new Blob([text], { type: 'application/octet-stream' });
    var url = URL.createObjectURL(blob);
    var link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
  }

  /* ---------- init ---------- */

  function init() {
    els.dateFormats = $('dateFormats');
    els.batFile = $('batFile');
    els.fileName = $('fileName');
    els.summary = $('summary');
    els.warnings = $('warnings');
    els.validation = $('validation');
    els.review = $('review');
    els.generateBtn = $('generateBtn');
    els.status = $('status');
    els.outputPanel = $('outputPanel');
    els.scriptPreview = $('scriptPreview');
    els.downloadBtn = $('downloadBtn');
    els.copyBtn = $('copyBtn');
    els.copyStatus = $('copyStatus');

    renderFormats();

    els.batFile.addEventListener('change', onFileChosen);
    els.generateBtn.addEventListener('click', onGenerate);
    els.downloadBtn.addEventListener('click', onDownload);
    els.copyBtn.addEventListener('click', onCopy);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})(window);
