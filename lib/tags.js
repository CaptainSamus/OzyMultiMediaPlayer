// Tags: lightweight, searchable labels on images, videos, Reels, YouTube/Twitch tiles, and
// sequences. A tile can carry multiple tags (saved as tags: ['architecture', ...] on its record).
// Tags integrate with Search (Ctrl+F / Ctrl+Shift+F), the Tags sidebar tab, and Tidy (Gather /
// Pack / Frame by tag). Pure rules live here, where they are tested.
{
  const PALETTE = [
    '#4f8cff', '#ff6b8b', '#38d9a9', '#b197fc',
    '#ffa94d', '#22b8cf', '#ffd43b', '#ff8787',
    '#69db7c', '#748ffc', '#f783ac', '#66d9e8',
  ];
  const SUGGESTED = ['architecture', 'music', 'cool art', 'video edit', 'blender'];
  const MAX_LEN = 32;
  const MAX_TAGS = 24;

  const Tags = {
    PALETTE,
    SUGGESTED,

    clean(raw) {
      if (typeof raw !== 'string') return '';
      return raw.trim().replace(/^#+/, '').replace(/\s+/g, ' ').trim().toLowerCase().slice(0, MAX_LEN);
    },

    parseInput(text) {
      if (typeof text !== 'string') return [];
      const out = [];
      const seen = new Set();
      for (const part of text.split(/[,\n;#]+/)) {
        const t = Tags.clean(part);
        if (!t || seen.has(t)) continue;
        seen.add(t);
        out.push(t);
        if (out.length >= MAX_TAGS) break;
      }
      return out;
    },

    fromRecord(v) {
      const raw = Array.isArray(v) ? v : (v && typeof v === 'object' ? v.tags : null);
      if (!Array.isArray(raw)) return [];
      const out = [];
      const seen = new Set();
      for (const item of raw) {
        const t = Tags.clean(typeof item === 'string' ? item : '');
        if (!t || seen.has(t)) continue;
        seen.add(t);
        out.push(t);
        if (out.length >= MAX_TAGS) break;
      }
      return out;
    },

    add(existing, toAdd) {
      const list = Array.isArray(toAdd) ? toAdd : Tags.parseInput(String(toAdd || ''));
      const out = Tags.fromRecord(existing);
      const seen = new Set(out);
      for (const item of list) {
        const t = Tags.clean(item);
        if (!t || seen.has(t) || out.length >= MAX_TAGS) continue;
        seen.add(t);
        out.push(t);
      }
      return out;
    },

    remove(existing, toRemove) {
      const target = Tags.clean(String(toRemove || ''));
      if (!target) return Tags.fromRecord(existing);
      return Tags.fromRecord(existing).filter((t) => t !== target);
    },

    has(existing, tag) {
      const target = Tags.clean(String(tag || ''));
      return !!target && Tags.fromRecord(existing).includes(target);
    },

    colorFor(tag) {
      const s = Tags.clean(String(tag || ''));
      if (!s) return PALETTE[0];
      let h = 2166136261;
      for (let i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 16777619);
      }
      return PALETTE[Math.abs(h) % PALETTE.length];
    },

    // Search helper: returns searchable string containing both "tag" and "#tag"
    searchText(tags) {
      const list = Tags.fromRecord(tags);
      return list.length ? list.map((t) => `#${t} ${t}`).join(' ') : '';
    },

    // Summary of all tags across items: [{ tag, count, color, ids }]
    // Sorted by count descending, then alphabetically.
    summary(items) {
      const map = new Map();
      for (const it of items || []) {
        if (!it) continue;
        for (const t of Tags.fromRecord(it)) {
          let rec = map.get(t);
          if (!rec) { rec = { tag: t, count: 0, color: Tags.colorFor(t), ids: [] }; map.set(t, rec); }
          rec.count++;
          if (it.id != null) rec.ids.push(it.id);
        }
      }
      return [...map.values()].sort((a, b) => (b.count - a.count) || a.tag.localeCompare(b.tag));
    },

    // Find a clean open top-left (x, y) to place a gathered tag cluster of (w, h) without
    // overlapping other board items. Places to the right of occupied bounds with generous margin.
    findOpenOrigin(occupiedRects, margin = 80) {
      const rs = (occupiedRects || []).filter((r) => r && [r.x, r.y, r.w, r.h].every(Number.isFinite));
      if (!rs.length) return { x: 0, y: 0 };
      const maxX = Math.max(...rs.map((r) => r.x + r.w));
      const minY = Math.min(...rs.map((r) => r.y));
      return { x: Math.round(maxX + margin), y: Math.round(minY) };
    },

    // When a frame expands to `expandedRect`, push away any overlapping nearby frames (and cascade
    // so pushed frames don't pile onto each other either).
    // `otherFrames`: [{ id, x, y, w, h }]. Returns [{ id, dx, dy }] for every frame that moved.
    pushAwayFrames(expandedRect, otherFrames, gap = 36) {
      if (!expandedRect || ![expandedRect.x, expandedRect.y, expandedRect.w, expandedRect.h].every(Number.isFinite)) return [];
      const cur = (otherFrames || [])
        .filter((f) => f && [f.x, f.y, f.w, f.h].every(Number.isFinite))
        .map((f) => ({ id: f.id, x: f.x, y: f.y, w: f.w, h: f.h, x0: f.x, y0: f.y }));
      if (!cur.length) return [];

      const sep = (a, b) => {
        const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) + gap;
        const oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) + gap;
        if (ox <= 0 || oy <= 0) return null;
        const acx = a.x + a.w / 2, acy = a.y + a.h / 2;
        const bcx = b.x + b.w / 2, bcy = b.y + b.h / 2;
        if (ox <= oy) {
          const dir = bcx >= acx ? 1 : -1;
          return { dx: dir * ox, dy: 0 };
        }
        const dir = bcy >= acy ? 1 : -1;
        return { dx: 0, dy: dir * oy };
      };

      // Iterative relaxation: anchor is expandedRect (fixed), push overlapping frames away
      for (let pass = 0; pass < 12; pass++) {
        let moved = false;
        for (const f of cur) {
          const d = sep(expandedRect, f);
          if (d) { f.x += d.dx; f.y += d.dy; moved = true; }
        }
        // Cascade between other frames so pushed frames don't overlap each other
        for (let i = 0; i < cur.length; i++) {
          for (let j = i + 1; j < cur.length; j++) {
            const d = sep(cur[i], cur[j]);
            if (d) {
              cur[j].x += d.dx; cur[j].y += d.dy;
              moved = true;
            }
          }
        }
        if (!moved) break;
      }

      return cur
        .map((f) => ({ id: f.id, dx: Math.round(f.x - f.x0), dy: Math.round(f.y - f.y0) }))
        .filter((r) => r.dx !== 0 || r.dy !== 0);
    },
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = Tags;
  else window.Tags = Tags;
}
