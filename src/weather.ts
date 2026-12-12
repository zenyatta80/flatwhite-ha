import { el, icon, moreInfo, type Hass, type Entity } from './types';
import css from './weather.css' with { type: 'text' };
import glass from './glass.css' with { type: 'text' };

/**
 * Weather: now, the next hours, and the week as temperature-range bars on one shared scale
 * (so a warm day visibly sits to the right of a cold one). Forecasts come from
 * weather.get_forecasts and refresh every 30 minutes or when the entity updates.
 */
export interface WeatherConfig { type?: string; entity: string; name?: string; /** 'auto' follows the Home Assistant theme's dark/light mode (for use outside the Flatwhite page). */ appearance?: 'auto'; /** Drop the glass rim, specular highlight and glow for a flat panel. */ flat?: boolean; /** Dashboard path to open when the card is tapped, instead of the more-info dialog. */ navigation_path?: string; }

interface Forecast { datetime: string; condition?: string; temperature?: number; templow?: number; precipitation?: number; wind_speed?: number; }

const LOOK: Record<string, [string, string, string]> = {
  // condition: [icon, night icon, tint]
  sunny: ['mdi:weather-sunny', 'mdi:weather-night', '#ffb340'],
  'clear-night': ['mdi:weather-night', 'mdi:weather-night', '#b7c4ff'],
  partlycloudy: ['mdi:weather-partly-cloudy', 'mdi:weather-night-partly-cloudy', '#ffb340'],
  cloudy: ['mdi:weather-cloudy', 'mdi:weather-cloudy', '#9aa7b9'],
  fog: ['mdi:weather-fog', 'mdi:weather-fog', '#9aa7b9'],
  rainy: ['mdi:weather-rainy', 'mdi:weather-rainy', '#3d9bff'],
  pouring: ['mdi:weather-pouring', 'mdi:weather-pouring', '#2f7fe0'],
  lightning: ['mdi:weather-lightning', 'mdi:weather-lightning', '#ffcc00'],
  'lightning-rainy': ['mdi:weather-lightning-rainy', 'mdi:weather-lightning-rainy', '#ffcc00'],
  snowy: ['mdi:weather-snowy', 'mdi:weather-snowy', '#9fd4ff'],
  'snowy-rainy': ['mdi:weather-snowy-rainy', 'mdi:weather-snowy-rainy', '#9fd4ff'],
  hail: ['mdi:weather-hail', 'mdi:weather-hail', '#9fd4ff'],
  windy: ['mdi:weather-windy', 'mdi:weather-windy', '#7fd1c7'],
  'windy-variant': ['mdi:weather-windy-variant', 'mdi:weather-windy-variant', '#7fd1c7'],
  exceptional: ['mdi:alert-circle-outline', 'mdi:alert-circle-outline', '#ff6b5a'],
};
const WORDS: Record<string, string> = {
  sunny: 'Sunny', 'clear-night': 'Clear', partlycloudy: 'Partly cloudy', cloudy: 'Cloudy', fog: 'Fog', rainy: 'Rain',
  pouring: 'Heavy rain', lightning: 'Thunder', 'lightning-rainy': 'Thunderstorms', snowy: 'Snow', 'snowy-rainy': 'Sleet',
  hail: 'Hail', windy: 'Windy', 'windy-variant': 'Windy', exceptional: 'Severe weather',
};

/** Temperature colour on an absolute scale, like Apple Weather's range bars. */
function tempColor(t: number) {
  const stops: [number, number[]][] = [[-5, [94, 92, 230]], [3, [90, 200, 250]], [10, [52, 199, 89]], [16, [255, 214, 10]], [22, [255, 159, 10]], [30, [255, 69, 58]]];
  if (t <= stops[0][0]) return `rgb(${stops[0][1]})`;
  for (let i = 1; i < stops.length; i++) {
    const [t1, c1] = stops[i];
    const [t0, c0] = stops[i - 1];
    if (t <= t1) {
      const f = (t - t0) / (t1 - t0);
      return `rgb(${c0.map((v, k) => Math.round(v + (c1[k] - v) * f)).join(',')})`;
    }
  }
  return `rgb(${stops[stops.length - 1][1]})`;
}

function isNight(when: Date) { const h = when.getHours(); return h < 7 || h >= 19; }

export class FlatwhiteWeatherCard extends HTMLElement {
  private root = this.attachShadow({ mode: 'open' });
  private config: WeatherConfig = { entity: '' };
  private data?: Hass;
  private nodes: Record<string, HTMLElement> = {};
  private daily: Forecast[] = [];
  private hourly: Forecast[] = [];
  private fetchedFor = '';
  private fetchedAt = 0;
  private timer?: ReturnType<typeof setInterval>;

  static get observedAttributes() { return ['appearance']; }
  attributeChangedCallback() { this.applyAppearance(); }

  setConfig(config: WeatherConfig) {
    if (!config.entity?.startsWith('weather.')) throw new Error('Select a weather entity.');
    this.config = { ...config };
    this.build();
    this.update();
  }
  set hass(value: Hass) { this.data = value; if (this.config.appearance === 'auto') this.applyAppearance(); this.update(); }
  get hass() { return this.data as Hass; }
  connectedCallback() { this.build(); this.update(); if (!this.timer) this.timer = setInterval(() => { this.fetchedAt = 0; this.update(); }, 30 * 60000); }
  disconnectedCallback() { if (this.timer) clearInterval(this.timer); this.timer = undefined; }
  getCardSize() { return 5; }

  private get entity(): Entity | undefined { return this.data?.states[this.config.entity]; }
  private get locale() { return this.data?.locale?.language || navigator.language; }
  /** Follow the user's HA time format (Profile > General): '12', '24', or 'language' / 'system' (locale default). */
  private get hour12(): boolean | undefined {
    const f = (this.data?.locale as { time_format?: string } | undefined)?.time_format;
    return f === '12' ? true : f === '24' ? false : undefined;
  }

  private open() {
    const path = this.config.navigation_path;
    if (!path) { moreInfo(this, this.config.entity); return; }
    history.pushState(null, '', path);
    window.dispatchEvent(new CustomEvent('location-changed', { detail: { replace: false } }));
  }

  /** Dark when the active theme's text colour is light (works for any theme, whatever the mode setting says). */
  private themeIsDark() {
    const probe = document.createElement('span');
    probe.style.color = getComputedStyle(this).getPropertyValue('--primary-text-color').trim();
    const valid = Boolean(probe.style.color);
    this.root.append(probe);
    const m = getComputedStyle(probe).color.match(/\d+(\.\d+)?/g);
    probe.remove();
    if (!valid || !m) return Boolean((this.data as unknown as { themes?: { darkMode?: boolean } } | undefined)?.themes?.darkMode);
    const [r, g, b] = m.map(Number);
    return (0.299 * r + 0.587 * g + 0.114 * b) > 140;
  }

  private applyAppearance() {
    const card = this.nodes.card;
    if (!card) return;
    const dark = this.config.appearance === 'auto' ? this.themeIsDark() : this.getAttribute('appearance') === 'dark';
    card.classList.toggle('dark', dark);
    card.classList.toggle('light', !dark);
  }

  private build() {
    if (this.nodes.card || !this.config.entity) return;
    const style = el('style');
    style.textContent = css + glass;
    const card = el('article', this.config.flat ? 'weather light flat' : 'weather light');
    this.nodes.card = card;

    const now = el('button', 'now');
    now.type = 'button';
    now.setAttribute('aria-label', 'Open weather details');
    now.addEventListener('click', () => this.open());
    card.addEventListener('click', e => { if (this.config.navigation_path && !(e.target as HTMLElement).closest('button')) this.open(); });
    this.nodes.glyph = el('span', 'glyph');
    const reading = el('div', 'reading');
    this.nodes.temp = el('span', 'temp');
    this.nodes.cond = el('span', 'cond');
    this.nodes.range = el('span', 'range');
    reading.append(this.nodes.temp, this.nodes.cond, this.nodes.range);
    now.append(this.nodes.glyph, reading);

    this.nodes.facts = el('div', 'facts');
    this.nodes.hours = el('div', 'hours');
    this.nodes.hours.setAttribute('aria-label', 'Next hours');
    const left = el('div', 'left');
    left.append(now, this.nodes.facts, this.nodes.hours);

    this.nodes.days = el('div', 'days');
    this.nodes.days.setAttribute('aria-label', 'Next days');

    card.append(left, this.nodes.days);
    this.root.replaceChildren(style, card);
    this.applyAppearance();
  }

  private async fetchForecasts() {
    const e = this.entity;
    if (!e || !this.data?.callWS) return;
    const key = `${this.config.entity}|${e.last_changed ?? ''}`;
    if (this.fetchedFor === key && Date.now() - this.fetchedAt < 30 * 60000) return;
    this.fetchedFor = key;
    this.fetchedAt = Date.now();
    const get = async (type: 'daily' | 'hourly') => {
      try {
        const r = await this.data!.callWS!({ type: 'call_service', domain: 'weather', service: 'get_forecasts', service_data: { type }, target: { entity_id: this.config.entity }, return_response: true });
        return (r?.response?.[this.config.entity]?.forecast ?? []) as Forecast[];
      } catch { return []; }
    };
    [this.daily, this.hourly] = await Promise.all([get('daily'), get('hourly')]);
    this.render();
  }

  private update() {
    if (!this.nodes.card || !this.data) return;
    void this.fetchForecasts();
    this.render();
  }

  private look(condition = '', when = new Date()) {
    const [day, night, tint] = LOOK[condition] ?? ['mdi:weather-cloudy', 'mdi:weather-cloudy', '#9aa7b9'];
    return { glyph: isNight(when) ? night : day, tint };
  }

  private render() {
    const n = this.nodes;
    const e = this.entity;
    if (!n.card || !e) return;
    const a = e.attributes;
    const unit = a.temperature_unit || '°C';
    const now = new Date();
    const cond = e.state;
    const lk = this.look(cond, now);
    n.glyph.replaceChildren(icon(lk.glyph));
    n.glyph.style.setProperty('--tint', lk.tint);
    n.temp.textContent = Number.isFinite(Number(a.temperature)) ? `${Math.round(Number(a.temperature))}°` : '–';
    n.cond.textContent = WORDS[cond] ?? cond.replace(/-/g, ' ');
    const today = this.daily[0];
    n.range.textContent = today ? `H ${Math.round(today.temperature ?? 0)}°  L ${Math.round(today.templow ?? 0)}°` : '';

    // Wind (arrow points where the wind blows to), humidity, UV.
    const facts: HTMLElement[] = [];
    if (Number.isFinite(Number(a.wind_speed))) {
      const f = el('span', 'fact');
      const arrow = icon('mdi:navigation');
      arrow.style.transform = `rotate(${(Number(a.wind_bearing) || 0) + 180}deg)`;
      f.append(arrow, el('span', '', `${Math.round(Number(a.wind_speed))} ${a.wind_speed_unit || 'km/h'}`));
      f.title = 'Wind';
      facts.push(f);
    }
    if (Number.isFinite(Number(a.humidity))) { const f = el('span', 'fact'); f.append(icon('mdi:water-percent'), el('span', '', `${Math.round(Number(a.humidity))}%`)); f.title = 'Humidity'; facts.push(f); }
    if (Number.isFinite(Number(a.uv_index))) { const f = el('span', 'fact'); f.append(icon('mdi:sun-wireless-outline'), el('span', '', `UV ${Math.round(Number(a.uv_index))}`)); f.title = 'UV index'; facts.push(f); }
    n.facts.replaceChildren(...facts);

    // Hours: now plus the next 5.
    const hourFmt = new Intl.DateTimeFormat(this.locale, { hour: '2-digit', hour12: this.hour12 });
    const upcoming = this.hourly.filter((h) => new Date(h.datetime).getTime() > now.getTime() - 30 * 60000).slice(0, 6);
    n.hours.replaceChildren(...upcoming.map((h, i) => {
      const when = new Date(h.datetime);
      const cell = el('div', 'hour');
      const l = this.look(h.condition, when);
      const g = el('span', 'hglyph'); g.style.setProperty('--tint', l.tint); g.append(icon(l.glyph));
      const rain = (h.precipitation ?? 0) >= 0.2 ? el('span', 'rain', `${(h.precipitation ?? 0).toFixed(1)}`) : el('span', 'rain', '');
      cell.append(el('span', 'htime', i === 0 ? 'Now' : hourFmt.format(when)), g, rain, el('span', 'htemp', `${Math.round(h.temperature ?? 0)}°`));
      return cell;
    }));
    n.hours.hidden = !upcoming.length;

    // Days: one shared min..max scale across the week.
    const days = this.daily.slice(0, 6);
    const lo = Math.min(...days.map((d) => d.templow ?? d.temperature ?? 0));
    const hi = Math.max(...days.map((d) => d.temperature ?? 0));
    const span = Math.max(1, hi - lo);
    const dayFmt = new Intl.DateTimeFormat(this.locale, { weekday: 'short' });
    const current = Number(a.temperature);
    n.days.replaceChildren(...days.map((d, i) => {
      const when = new Date(d.datetime);
      const row = el('div', 'day');
      const l = this.look(d.condition, new Date(when.setHours(12)));
      const g = el('span', 'dglyph'); g.style.setProperty('--tint', l.tint); g.append(icon(l.glyph));
      const low = d.templow ?? d.temperature ?? 0;
      const high = d.temperature ?? 0;
      const bar = el('span', 'bar');
      const fill = el('span', 'fill');
      fill.style.left = `${((low - lo) / span) * 100}%`;
      fill.style.right = `${100 - ((high - lo) / span) * 100}%`;
      fill.style.background = `linear-gradient(90deg, ${tempColor(low)}, ${tempColor(high)})`;
      bar.append(fill);
      if (i === 0 && Number.isFinite(current)) {
        const dot = el('span', 'dot');
        dot.style.left = `${Math.max(0, Math.min(100, ((current - lo) / span) * 100))}%`;
        dot.title = `Now ${Math.round(current)}°`;
        bar.append(dot);
      }
      const rain = (d.precipitation ?? 0) >= 0.5 ? `${Math.round(d.precipitation ?? 0)} mm` : '';
      row.append(el('span', 'dname', i === 0 ? 'Today' : dayFmt.format(new Date(d.datetime))), g, el('span', 'drain', rain), el('span', 'dlow', `${Math.round(low)}°`), bar, el('span', 'dhigh', `${Math.round(high)}°`));
      return row;
    }));
    n.days.hidden = !days.length;
    n.card.setAttribute('aria-label', `Weather: ${n.temp.textContent}${unit.replace('°', '')}, ${n.cond.textContent}`);
  }
}
