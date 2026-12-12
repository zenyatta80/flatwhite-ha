import { el, icon, button, moreInfo, connected, readable, type Hass, type Entity } from './types';
import css from './vacuums.css' with { type: 'text' };
import glass from './glass.css' with { type: 'text' };
import { bindPhoto } from './photos';

/**
 * Robot vacuums in the Flatwhite style: a selector, the live map (when the vacuum has an image
 * entity), status and battery, start / pause / dock / find, per-vacuum settings and quick cleans.
 * Integration-agnostic: every companion entity is named in the config (works with Roborock,
 * iRobot, Dreame ...). Always flat (no rim or glow).
 */
export interface VacuumsConfig {
  type?: string;
  title?: string;
  hide_title?: boolean;
  appearance?: 'auto';
  /** Dashboard path (or #popup hash) opened when the status tile is tapped; defaults to the more-info dialog. */
  navigation_path?: string;
  vacuums: {
    entity: string;
    name?: string;
    /** sensor with the battery percentage (falls back to the vacuum's battery_level attribute) */
    battery?: string;
    /** image entity with the live map */
    map?: string;
    /** Dashboard popup hash (or path) opened when this vacuum's status tile is tapped; falls back to the card-level navigation_path, then the more-info dialog. */
    popup?: string;
    /** product photo shown beside the status (a URL, e.g. /local/flatwhite-home/photos/vacuum.webp) */
    photo?: string;
    /** sensor with the room being cleaned */
    room?: string;
    /** sensor with the cleaning progress, in percent */
    progress?: string;
    /** sensor that reads 'none'/'ok' when healthy; anything else is shown as a problem */
    error?: string;
    /** pickers: a select.* entity, or the vacuum entity itself for its suction (fan speed) */
    settings?: { entity: string; label?: string; icon?: string }[];
    /** one-tap cleans: a button.* (pressed), a script.* / scene.* (turned on), or a service call */
    actions?: { entity?: string; name?: string; icon?: string; call?: { service: string; data?: Record<string, unknown> } }[];
  }[];
}

const STATUS: Record<string, string> = {
  docked: 'Docked', cleaning: 'Cleaning', paused: 'Paused', returning: 'Heading home', idle: 'Idle',
  error: 'Needs attention', unavailable: 'Unavailable', unknown: 'Unavailable',
};
const BUSY = ['cleaning', 'returning'];

function valid(s?: string) { return !!s && s !== 'unknown' && s !== 'unavailable'; }
function nice(v: string) { return v.replace(/_/g, ' ').replace(/^./, c => c.toUpperCase()); }

export class FlatwhiteVacuumsCard extends HTMLElement {
  private root = this.attachShadow({ mode: 'open' });
  private config: VacuumsConfig = { vacuums: [] };
  private data?: Hass;
  private selected = '';
  private chosen = false;
  private nodes: Record<string, HTMLElement> = {};
  private tabs: { entity: string; button: HTMLElement }[] = [];
  private busy = false;
  private sig = '';

  setConfig(config: VacuumsConfig) {
    if (!config.vacuums?.length) throw new Error('List at least one vacuum under vacuums.');
    this.config = { ...config };
    this.selected = config.vacuums[0].entity;
    this.chosen = false;
    this.nodes = {};
    this.sig = '';
    this.build();
    this.update();
  }
  set hass(value: Hass) { this.data = value; this.update(); }
  get hass() { return this.data as Hass; }
  getCardSize() { return 7; }

  private entity(id?: string): Entity | undefined { return id ? this.data?.states[id] : undefined; }
  private current() { return this.config.vacuums.find(v => v.entity === this.selected) ?? this.config.vacuums[0]; }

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

  private build() {
    const style = el('style');
    style.textContent = css + glass;
    const card = el('article', 'vac light');
    this.nodes.card = card;
    if (!this.config.hide_title) {
      const head = el('div', 'vac-head'); head.append(el('h2', '', this.config.title || 'Vacuums')); card.append(head);
    }

    const tabs = el('div', 'speakers'); tabs.setAttribute('role', 'radiogroup');
    this.tabs = [];
    for (const v of this.config.vacuums) {
      const b = el('button', 'speaker'); b.type = 'button'; b.setAttribute('role', 'radio');
      const glyph = el('span', 'speaker-glyph'); glyph.append(icon('mdi:robot-vacuum'));
      b.append(glyph, el('span', 'speaker-name', v.name || v.entity.split('.')[1].replace(/_/g, ' ')));
      b.addEventListener('click', () => { this.selected = v.entity; this.chosen = true; this.sig = ''; this.update(); });
      this.tabs.push({ entity: v.entity, button: b }); tabs.append(b);
    }
    tabs.hidden = this.tabs.length < 2;
    card.append(tabs);

    const hero = el('button', 'hero'); hero.type = 'button'; hero.setAttribute('aria-label', 'Vacuum details');
    hero.addEventListener('click', () => {
      const path = this.current().popup || this.config.navigation_path;
      if (!path) { moreInfo(this, this.selected); return; }
      history.pushState(null, '', path.startsWith('#') ? `${location.pathname}${location.search}${path}` : path);
      window.dispatchEvent(new CustomEvent('location-changed', { detail: { replace: false } }));
    });
    const map = el('div', 'map');
    const img = el('img'); img.alt = 'Live map'; img.hidden = true;
    const fallback = el('span', 'map-fallback'); fallback.append(icon('mdi:robot-vacuum'));
    map.append(img, fallback);
    this.nodes.img = img; this.nodes.fallback = fallback; this.nodes.map = map;
    const text = el('div', 'hero-text');
    this.nodes.status = el('div', 'hero-status'); this.nodes.detail = el('div', 'hero-detail');
    this.nodes.problem = el('div', 'hero-problem');
    text.append(this.nodes.status, this.nodes.detail, this.nodes.problem);
    const product = el('img', 'product'); product.alt = ''; product.hidden = true;
    this.nodes.product = product;
    hero.append(map, text, product);
    card.append(hero);

    // Large live map, full width, like the Flatwhite vacuum card (shown only when the vacuum has one).
    const big = el('button', 'bigmap'); big.type = 'button'; big.setAttribute('aria-label', 'Open the live map');
    big.addEventListener('click', () => moreInfo(this, this.current().map || this.selected));
    const bigImg = el('img'); bigImg.alt = 'Live cleaning map'; bigImg.decoding = 'async';
    big.append(bigImg); big.hidden = true;
    this.nodes.big = big; this.nodes.bigImg = bigImg;
    card.append(big);

    const bar = el('div', 'vac-bar');
    this.nodes.go = button('Start cleaning', 'mdi:play', () => void this.run('go'), 'go-button');
    this.nodes.dock = button('Return to dock', 'mdi:home-import-outline', () => void this.run('dock'), 'bar-button');
    this.nodes.find = button('Find the vacuum', 'mdi:map-marker-radius-outline', () => void this.run('find'), 'bar-button');
    bar.append(this.nodes.dock, this.nodes.go, this.nodes.find);
    card.append(bar);

    this.nodes.settings = el('div', 'vac-settings');
    this.nodes.actions = el('div', 'vac-actions');
    card.append(this.nodes.settings, this.nodes.actions);
    this.root.replaceChildren(style, card);
  }

  private async run(kind: 'go' | 'dock' | 'find') {
    const v = this.current(); const e = this.entity(v.entity);
    if (!this.data || !e || this.busy) return;
    const state = e.state;
    const service = kind === 'dock' ? 'return_to_base' : kind === 'find' ? 'locate' : state === 'cleaning' ? 'pause' : 'start';
    this.busy = true; this.update();
    try { await this.data.callService('vacuum', service, { entity_id: v.entity }); } catch { /* ignore */ }
    finally { this.busy = false; this.update(); }
  }

  private async press(action: { entity?: string; call?: { service: string; data?: Record<string, unknown> } }) {
    if (!this.data) return;
    if (action.call) {
      const [d, svc] = action.call.service.split('.');
      try { await this.data.callService(d, svc, { entity_id: this.selected, ...(action.call.data || {}) }); } catch { /* ignore */ }
      return;
    }
    const entity = action.entity || '';
    const [domain] = entity.split('.');
    try {
      if (domain === 'button') await this.data.callService('button', 'press', { entity_id: entity });
      else if (domain === 'script') await this.data.callService('script', 'turn_on', { entity_id: entity });
      else if (domain === 'scene') await this.data.callService('scene', 'turn_on', { entity_id: entity });
      else await this.data.callService('homeassistant', 'turn_on', { entity_id: entity });
    } catch { /* ignore */ }
  }

  private async choose(setting: { entity: string }, option: string) {
    if (!this.data) return;
    const v = this.current();
    try {
      if (setting.entity === v.entity) await this.data.callService('vacuum', 'set_fan_speed', { entity_id: v.entity, fan_speed: option });
      else await this.data.callService('select', 'select_option', { entity_id: setting.entity, option });
    } catch { /* ignore */ }
  }

  private lists() {
    const v = this.current();
    // Rebuild the pickers and quick cleans only when the selected vacuum (or their option sets) change.
    const parts = [v.entity, ...(v.settings || []).map(s => s.entity + ':' + ((s.entity === v.entity ? this.entity(v.entity)?.attributes.fan_speed_list : this.entity(s.entity)?.attributes.options) || []).join(','))];
    const sig = parts.join('|');
    if (sig === this.sig) return;
    this.sig = sig;

    const settings = this.nodes.settings; settings.replaceChildren();
    for (const s of v.settings || []) {
      const e = this.entity(s.entity);
      const options: string[] = (s.entity === v.entity ? this.entity(v.entity)?.attributes.fan_speed_list : e?.attributes.options) || [];
      if (!options.length) continue;
      const row = el('label', 'setting');
      const lab = el('span', 'setting-label'); lab.append(icon(s.icon || (s.entity === v.entity ? 'mdi:fan' : 'mdi:tune-variant')), el('span', '', s.label || e?.attributes.friendly_name || 'Setting'));
      const pick = el('select');
      pick.setAttribute('aria-label', s.label || 'Setting');
      for (const o of options) { const op = el('option', '', nice(o)); op.value = o; pick.append(op); }
      pick.addEventListener('change', () => void this.choose(s, pick.value));
      pick.dataset.entity = s.entity;
      row.append(lab, pick); settings.append(row);
    }
    settings.hidden = !settings.childElementCount;

    const actions = this.nodes.actions; actions.replaceChildren();
    for (const a of v.actions || []) {
      const b = el('button', 'action'); b.type = 'button';
      b.append(icon(a.icon || 'mdi:broom'), el('span', '', a.name || this.entity(a.entity)?.attributes.friendly_name || a.entity || 'Clean'));
      b.addEventListener('click', () => { void this.press(a); b.classList.add('sent'); setTimeout(() => b.classList.remove('sent'), 1200); });
      actions.append(b);
    }
    actions.hidden = !actions.childElementCount;
  }

  private update() {
    if (!this.nodes.status || !this.data) return;
    const dark = this.config.appearance === 'auto' ? this.themeIsDark() : false;
    this.nodes.card.classList.toggle('dark', dark);
    this.nodes.card.classList.toggle('light', !dark);
    // Until a vacuum is picked, follow whichever one is working.
    if (!this.chosen) {
      const active = this.config.vacuums.find(v => BUSY.includes(this.entity(v.entity)?.state || ''));
      if (active && active.entity !== this.selected) { this.selected = active.entity; this.sig = ''; }
    }
    this.lists();
    const v = this.current();
    const e = this.entity(v.entity);
    const state = e?.state || 'unavailable';
    const available = connected(this.data) && valid(state);

    for (const t of this.tabs) {
      const on = t.entity === this.selected;
      t.button.classList.toggle('selected', on); t.button.setAttribute('aria-checked', String(on));
      t.button.classList.toggle('playing', BUSY.includes(this.entity(t.entity)?.state || ''));
    }

    const room = this.entity(v.room)?.state;
    const progress = Number(this.entity(v.progress)?.state);
    const battery = valid(this.entity(v.battery)?.state) ? Number(this.entity(v.battery)!.state) : Number(e?.attributes.battery_level);
    this.nodes.status.textContent = STATUS[state] || readable(state);
    const bits: string[] = [];
    if (Number.isFinite(battery)) bits.push(`${Math.round(battery)}% battery`);
    if (state === 'cleaning' && valid(room) && room !== 'none') bits.push(String(room));
    if (state === 'cleaning' && Number.isFinite(progress) && progress > 0) bits.push(`${Math.round(progress)}% done`);
    this.nodes.detail.textContent = bits.join(' · ');
    const err = this.entity(v.error)?.state;
    const problem = valid(err) && !['none', 'ok', 'no_error', 'no error'].includes(String(err).toLowerCase());
    this.nodes.problem.textContent = problem ? nice(String(err)) : '';
    this.nodes.problem.hidden = !problem;
    this.nodes.card.classList.toggle('working', BUSY.includes(state));

    const pic = this.entity(v.map)?.attributes.entity_picture as string | undefined;
    const bigImg = this.nodes.bigImg as HTMLImageElement;
    this.nodes.big.hidden = !pic;
    if (pic && bigImg.getAttribute('src') !== pic) bigImg.src = pic;
    // The status text and product photo are the header; no separate icon tile.
    this.nodes.map.hidden = true;
    const product = this.nodes.product as HTMLImageElement;
    if (v.photo && product.dataset.src !== v.photo) { product.dataset.src = v.photo; bindPhoto(product, v.photo); }
    if (!v.photo) product.hidden = true;

    const cleaning = state === 'cleaning';
    (this.nodes.go as HTMLButtonElement).disabled = !available || this.busy;
    this.nodes.go.replaceChildren(icon(cleaning ? 'mdi:pause' : 'mdi:play'));
    this.nodes.go.setAttribute('aria-label', cleaning ? 'Pause cleaning' : state === 'paused' ? 'Resume cleaning' : 'Start cleaning');
    this.nodes.go.title = this.nodes.go.getAttribute('aria-label')!;
    (this.nodes.dock as HTMLButtonElement).disabled = !available || this.busy || state === 'docked' || state === 'returning';
    (this.nodes.find as HTMLButtonElement).disabled = !available || this.busy;

    for (const pick of this.nodes.settings.querySelectorAll<HTMLSelectElement>('select')) {
      const id = pick.dataset.entity!;
      const cur = id === v.entity ? e?.attributes.fan_speed : this.entity(id)?.state;
      if (cur && pick.value !== cur && this.root.activeElement !== pick) pick.value = String(cur);
      pick.disabled = !available || !valid(String(cur ?? ''));
    }
  }
}
