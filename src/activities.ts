import { el, icon, button, moreInfo, type Hass, type Entity } from './types';
import css from './activities.css' with { type: 'text' };
import glass from './glass.css' with { type: 'text' };

/**
 * Live activity pills, as under the Flatwhite home greeting: what is playing, and appliances
 * that are running with the time left. Only active things are shown; with nothing going on the
 * card hides itself. Flat (no rim or glow).
 */
export interface ActivitiesConfig {
  type?: string;
  appearance?: 'auto';
  media?: { entity: string; name?: string; popup?: string }[];
  /** Entities (scripts, switches, booleans) that, while 'on', hide the now-playing pills, e.g. a script that is announcing over the speakers. */
  hide_media_when?: string[];
  /** Vacuums that are mid-job (cleaning, paused or stopped off the dock) get a pill; tapping it opens `popup`. */
  vacuums?: { entity: string; name?: string; room?: string; popup?: string }[];
  appliances?: {
    name: string;
    icon?: string;
    /** binary_sensor (or any entity) that is 'on' / running while the appliance works */
    running: string;
    /** timestamp sensor with the estimated finish time */
    finish?: string;
    /** fallback: sensor with the minutes left */
    remaining?: string;
    /** pill colour, any CSS colour */
    color?: string;
    popup?: string;
  }[];
}

interface Pill { key: string; title: string; detail: string; icon: string; image?: string; color: string; open?: () => void; controls?: { glyph: string; label: string; run: () => void }[] }

function valid(s?: string) { return !!s && s !== 'unknown' && s !== 'unavailable' && s !== 'none'; }
function left(mins: number) {
  if (mins < 1) return 'Finishing';
  const h = Math.floor(mins / 60), m = Math.round(mins % 60);
  return h ? `${h}h ${m}m left` : `${m} min left`;
}

export class FlatwhiteActivitiesCard extends HTMLElement {
  private root = this.attachShadow({ mode: 'open' });
  private config: ActivitiesConfig = {};
  private data?: Hass;
  private nodes: Record<string, HTMLElement> = {};
  private sig = '';
  private timer?: number;
  private shown = new Set<string>();

  setConfig(config: ActivitiesConfig) {
    if (!config.media?.length && !config.appliances?.length && !config.vacuums?.length) throw new Error('Add media players and/or appliances.');
    this.config = { ...config };
    this.nodes = {}; this.sig = ''; this.shown = new Set();
    const style = el('style'); style.textContent = css + glass;
    const wrap = el('div', 'activities light');
    this.nodes.wrap = wrap;
    this.root.replaceChildren(style, wrap);
    this.update();
  }
  set hass(value: Hass) { this.data = value; this.update(); }
  get hass() { return this.data as Hass; }
  getCardSize() { return 1; }
  connectedCallback() { this.timer = window.setInterval(() => this.update(), 20000); }
  disconnectedCallback() { if (this.timer) window.clearInterval(this.timer); }

  private entity(id?: string): Entity | undefined { return id ? this.data?.states[id] : undefined; }

  private themeIsDark() {
    const probe = document.createElement('span');
    probe.style.color = getComputedStyle(this).getPropertyValue('--primary-text-color').trim();
    const ok = Boolean(probe.style.color);
    this.root.append(probe);
    const m = getComputedStyle(probe).color.match(/\d+(\.\d+)?/g);
    probe.remove();
    if (!ok || !m) return Boolean(this.data?.themes?.darkMode);
    const [r, g, b] = m.map(Number);
    return (0.299 * r + 0.587 * g + 0.114 * b) > 140;
  }

  private go(target?: string, entity?: string) {
    if (!target) { if (entity) moreInfo(this, entity); return; }
    history.pushState(null, '', target.startsWith('#') ? `${location.pathname}${location.search}${target}` : target);
    window.dispatchEvent(new CustomEvent('location-changed', { detail: { replace: false } }));
  }

  private pills(): Pill[] {
    const out: Pill[] = [];
    const muted = (this.config.hide_media_when || []).some(id => this.entity(id)?.state === 'on');
    for (const m of muted ? [] : this.config.media || []) {
      const e = this.entity(m.entity);
      if (e?.state !== 'playing') continue;
      const title = e.attributes.media_title || m.name || 'Playing';
      const bits = [e.attributes.media_artist, m.name].filter(Boolean);
      out.push({
        key: `media:${m.entity}`, title, detail: bits.join(' · '), icon: 'mdi:music', color: '#b9814a',
        image: e.attributes.entity_picture as string | undefined,
        open: () => this.go(m.popup, m.entity),
        controls: [{ glyph: 'mdi:pause', label: 'Pause', run: () => void this.data?.callService('media_player', 'media_pause', { entity_id: m.entity }).catch(() => {}) }],
      });
    }
    // One pill for all vacuums that are mid-job.
    const working = (this.config.vacuums || []).map(v => ({ v, e: this.entity(v.entity) }))
      .filter(({ e }) => ['cleaning', 'paused', 'idle'].includes(e?.state || ''));
    if (working.length) {
      const word = (st?: string) => st === 'cleaning' ? 'cleaning' : st === 'paused' ? 'paused' : 'stopped';
      const names = working.map(({ v, e }) => {
        const room = this.entity(v.room)?.state;
        const base = v.name || e?.attributes.friendly_name || 'Vacuum';
        return e?.state === 'cleaning' && valid(room) ? `${base} · ${room}` : base;
      });
      const states = new Set(working.map(({ e }) => e!.state));
      const title = working.length === 1
        ? word(working[0].e!.state).replace(/^./, c => c.toUpperCase())
        : states.size === 1 ? `${working.length} vacuums ${word(working[0].e!.state)}` : `${working.length} vacuums active`;
      out.push({
        key: 'vacuums', title, detail: working.length === 1 ? names[0] : working.map(({ v, e }) => v.name || e?.attributes.friendly_name || 'Vacuum').join(' · '),
        icon: 'mdi:robot-vacuum', color: '#30b0c7',
      });
    }
    for (const a of this.config.appliances || []) {
      if (this.entity(a.running)?.state !== 'on') continue;
      let mins = NaN;
      const fin = this.entity(a.finish)?.state;
      if (valid(fin)) { const t = Date.parse(fin!); if (Number.isFinite(t)) mins = (t - Date.now()) / 60000; }
      if (!(mins >= 0) && a.remaining && valid(this.entity(a.remaining)?.state)) mins = Number(this.entity(a.remaining)!.state);
      out.push({
        key: `app:${a.running}`, title: mins >= 0 && Number.isFinite(mins) ? left(mins) : 'Running', detail: a.name,
        icon: a.icon || 'mdi:washing-machine', color: a.color || '#0a84ff',
        open: () => this.go(a.popup, a.running),
      });
    }
    return out;
  }

  private update() {
    if (!this.data || !this.nodes.wrap) return;
    const dark = this.config.appearance === 'auto' ? this.themeIsDark() : false;
    this.nodes.wrap.classList.toggle('dark', dark);
    this.nodes.wrap.classList.toggle('light', !dark);
    const list = this.pills();
    const sig = JSON.stringify(list.map(p => [p.key, p.title, p.detail, p.image, (p.controls || []).map(c => c.glyph)]));
    if (sig === this.sig) return;
    this.sig = sig;
    const prev = this.shown;
    this.shown = new Set(list.map(p => p.key));
    this.nodes.wrap.replaceChildren(...list.map(p => {
      const item = el('div', 'activity'); item.style.setProperty('--tone', p.color);
      const main = p.open ? el('button', 'activity-main') : el('div', 'activity-main static');
      if (main instanceof HTMLButtonElement) main.type = 'button';
      const badge = el('span', 'activity-icon');
      if (p.image) { const img = el('img'); img.alt = ''; img.src = p.image; badge.append(img); badge.classList.add('art'); }
      else badge.append(icon(p.icon));
      const text = el('span', 'activity-text'); text.append(el('span', 'activity-title', p.title), el('span', 'activity-detail', p.detail));
      main.append(badge, text); if (p.open) main.addEventListener('click', p.open);
      item.append(main);
      for (const c of p.controls || []) item.append(button(c.label, c.glyph, c.run, 'activity-control'));
      if (!prev.has(p.key) && !matchMedia('(prefers-reduced-motion: reduce)').matches)
        item.animate([{ opacity: 0, transform: 'scale(.82)', filter: 'blur(6px)' }, { opacity: 1, transform: 'none', filter: 'blur(0)' }], { duration: 520, easing: 'cubic-bezier(.3,1.35,.5,1)' });
      return item;
    }));
    this.toggleAttribute('empty', !list.length);
    this.style.display = list.length ? '' : 'none';
  }
}
