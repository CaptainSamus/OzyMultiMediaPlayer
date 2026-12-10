// Google Docs / Sheets / Slides live tile URL helpers.
// Only allows https://docs.google.com/(document|spreadsheets|presentation)/...
{
  const DOC_RE = /^https?:\/\/docs\.google\.com\/(document|spreadsheets|presentation)\/(?:u\/\d+\/)?d\/([a-zA-Z0-9_-]{10,})(?:\/([^?#]*))?/i;
  const CREATE_RE = /^https?:\/\/docs\.google\.com\/(document|spreadsheets|presentation)\/(?:u\/\d+\/)?create(?:[/?#]|$)/i;

  const KIND_MAP = {
    document: { kind: 'doc', label: 'Google Doc', suffix: / - Google Docs$/i },
    spreadsheets: { kind: 'sheet', label: 'Google Sheet', suffix: / - Google Sheets$/i },
    presentation: { kind: 'slide', label: 'Google Slides', suffix: / - Google Slides$/i },
  };

  const GoogleDocs = {
    CREATE_DOC_URL: 'https://docs.google.com/document/create',

    parseUrl(raw) {
      if (typeof raw !== 'string') return null;
      const trimmed = raw.trim();
      if (!trimmed) return null;
      let m = trimmed.match(DOC_RE);
      if (m) {
        const seg = m[1].toLowerCase();
        const id = m[2];
        const info = KIND_MAP[seg] || KIND_MAP.document;
        return {
          kind: info.kind,
          id,
          label: info.label,
          url: `https://docs.google.com/${seg}/d/${id}/edit`,
        };
      }
      m = trimmed.match(CREATE_RE);
      if (m) {
        const seg = m[1].toLowerCase();
        const info = KIND_MAP[seg] || KIND_MAP.document;
        return {
          kind: info.kind,
          id: null,
          label: `New ${info.label}`,
          url: `https://docs.google.com/${seg}/create`,
        };
      }
      return null;
    },

    isGoogleDocUrl(raw) {
      return !!GoogleDocs.parseUrl(raw);
    },

    isAllowedNavUrl(raw) {
      if (typeof raw !== 'string') return false;
      try {
        const u = new URL(raw);
        if (u.protocol !== 'https:') return false;
        const h = u.hostname.toLowerCase();
        return h === 'docs.google.com' || h === 'accounts.google.com' || h === 'drive.google.com' || h.endsWith('.google.com');
      } catch {
        return false;
      }
    },

    cleanTitle(raw, fallback = 'Google Doc') {
      if (typeof raw !== 'string') return fallback;
      const cleaned = raw
        .replace(/ - Google Docs$/i, '')
        .replace(/ - Google Sheets$/i, '')
        .replace(/ - Google Slides$/i, '')
        .trim();
      return cleaned || fallback;
    },
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = GoogleDocs;
  else window.GoogleDocs = GoogleDocs;
}
