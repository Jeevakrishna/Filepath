/*
 * date-format.js
 * Date format definitions and date-placeholder resolution.
 *
 * Only documented placeholders are replaced: %TODAY% and {DATE}.
 * Batch variables such as %1, %2 or %ERRORLEVEL% are never touched.
 */
(function (global) {
  'use strict';

  var FORMATS = [
    { id: 'ydm',  label: 'Year-Day-Month',           pattern: '%Y%d%m' },
    { id: 'ymd',  label: 'Year-Month-Day',           pattern: '%Y%m%d' },
    { id: 'dmy',  label: 'Day-Month-Year',           pattern: '%d%m%Y' },
    { id: 'ymd2', label: 'Two-digit Year-Month-Day', pattern: '%y%m%d' }
  ];

  var PLACEHOLDERS = ['%TODAY%', '{DATE}'];

  var PLACEHOLDER_RE = /%TODAY%|\{DATE\}/gi;

  function pad(value, length) {
    var s = String(value);
    while (s.length < length) { s = '0' + s; }
    return s;
  }

  function getFormatById(id) {
    for (var i = 0; i < FORMATS.length; i++) {
      if (FORMATS[i].id === id) { return FORMATS[i]; }
    }
    return FORMATS[0];
  }

  /* Format a local date with the given pattern using %Y %y %m %d tokens. */
  function format(pattern, date) {
    var d = date || new Date();
    var year = d.getFullYear();
    return String(pattern)
      .replace(/%Y/g, pad(year, 4))
      .replace(/%y/g, pad(year % 100, 2))
      .replace(/%m/g, pad(d.getMonth() + 1, 2))
      .replace(/%d/g, pad(d.getDate(), 2));
  }

  /* Human-readable local timestamp for the generated file header. */
  function timestamp(date) {
    var d = date || new Date();
    return pad(d.getFullYear(), 4) + '-' + pad(d.getMonth() + 1, 2) + '-' + pad(d.getDate(), 2) +
      ' ' + pad(d.getHours(), 2) + ':' + pad(d.getMinutes(), 2) + ':' + pad(d.getSeconds(), 2);
  }

  function hasPlaceholder(value) {
    PLACEHOLDER_RE.lastIndex = 0;
    return PLACEHOLDER_RE.test(String(value || ''));
  }

  /* Replace only the supported placeholders with the resolved date string. */
  function resolvePlaceholders(value, formattedDate) {
    if (value === null || value === undefined) { return value; }
    return String(value).replace(PLACEHOLDER_RE, formattedDate);
  }

  global.DateFormat = {
    FORMATS: FORMATS,
    PLACEHOLDERS: PLACEHOLDERS,
    getFormatById: getFormatById,
    format: format,
    timestamp: timestamp,
    hasPlaceholder: hasPlaceholder,
    resolvePlaceholders: resolvePlaceholders
  };
})(window);
