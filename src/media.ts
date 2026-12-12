import { el, icon, button, moreInfo, connected, syncRange, fillRanges, throttle, type Hass, type Entity } from './types';
import css from './media.css' with { type: 'text' };
import glass from './glass.css' with { type: 'text' };

/**
 * Now playing, as in the Flatwhite home page: a speaker selector, artwork, track, transport and volume.
 * Standalone so it can sit on any dashboard. Always flat (no rim or glow).
 */
export interface MediaConfig { type?: string; title?: string; /** Omit the card's own heading (e.g. when the dashboard supplies a section title). */ hide_title?: boolean; appearance?: 'auto'; media: { entity: string; name?: string; /** Dashboard popup hash (e.g. "#kitchen_media_player") to open instead of the more-info dialog. */ popup?: string }[]; }

function validState(s?: string) { return !!s && s !== 'unknown' && s !== 'unavailable'; }
const OFFISH = ['off', 'unavailable', 'unknown', 'standby'];

export class FlatwhiteMediaCard extends HTMLElement {
  private root = this.attachShadow({ mode: 'open' });
  private config: MediaConfig = { media: [] };
  private data?: Hass;
  private selected = '';
  private chosen = false;
  private pending = new Set<string>();
  private nodes: Record<string, HTMLElement> = {};
  private speakers: { entity: string; button: HTMLElement }[] = [];

  setConfig(config: MediaConfig) {
    if (!config.media?.length) throw new Error('List at least one media player under media.');
    this.config = { ...config };
    this.selected = config.media[0].entity;
    this.chosen = false;
    this.nodes = {};
    this.build();
    this.update();
  }
  set hass(value: Hass) { this.data = value; this.update(); }
  get hass() { return this.data as Hass; }
  getCardSize() { return 6; }

  private entity(id: string): Entity | undefined { return this.data?.states[id]; }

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

  private build() {
    const style = el('style');
    style.textContent = css + glass;
    const card = el('article', 'media light');
    this.nodes.card = card;
    const head = el('div', 'media-head');
    head.append(el('h2', '', this.config.title || 'Listening'));
    if (!this.config.hide_title) card.append(head);

    const speakers = el('div', 'speakers');
    speakers.setAttribute('role', 'radiogroup');
    this.speakers = [];
    for (const m of this.config.media) {
      const b = el('button', 'speaker'); b.type = 'button'; b.setAttribute('role', 'radio');
      const glyph = el('span', 'speaker-glyph');
      glyph.append(icon(/tv/i.test(m.entity + (m.name || '')) ? 'mdi:television' : 'mdi:speaker'));
      b.append(glyph, el('span', 'speaker-name', m.name || m.entity.split('.')[1].replace(/_/g, ' ')));
      b.addEventListener('click', () => { this.selected = m.entity; this.chosen = true; this.update(); });
      this.speakers.push({ entity: m.entity, button: b });
      speakers.append(b);
    }
    speakers.hidden = this.speakers.length < 2;
    card.append(speakers);

    const display = el('div', 'media-display');
    const art = el('div', 'album');
    const image = el('img'); image.alt = 'Current album artwork'; image.hidden = true;
    const fallback = el('span', 'album-fallback'); fallback.append(icon('mdi:music'));
    art.append(image, fallback);
    const text = el('div', 'track');
    this.nodes.title = el('div', 'track-title'); this.nodes.artist = el('div', 'track-artist');
    text.append(this.nodes.title, this.nodes.artist);
    display.append(art, text);
    card.append(display);
    this.nodes.art = image; this.nodes.fallback = fallback;

    const transport = el('div', 'transport');
    this.nodes.previous = button('Previous track', 'mdi:skip-previous', () => void this.call('media_previous_track'));
    this.nodes.play = button('Play / pause', 'mdi:play', () => void this.call('media_play_pause'), 'play-button');
    this.nodes.next = button('Next track', 'mdi:skip-next', () => void this.call('media_next_track'));
    transport.append(this.nodes.previous, this.nodes.play, this.nodes.next);
    card.append(transport);

    const volume = el('div', 'volume'); volume.append(icon('mdi:volume-low'));
    const slider = el('input'); slider.type = 'range'; slider.min = '0'; slider.max = '100'; slider.step = '1';
    slider.setAttribute('aria-label', 'Speaker volume');
    const setVolume = throttle(v => void this.data?.callService('media_player', 'volume_set', { entity_id: this.selected, volume_level: v / 100 }).catch(() => {}));
    slider.addEventListener('input', () => { syncRange(slider); this.nodes.volumeText.textContent = slider.value + '%'; setVolume(Number(slider.value)); });
    slider.addEventListener('change', () => setVolume(Number(slider.value), true));
    this.nodes.volume = slider; this.nodes.volumeText = el('span', 'volume-value');
    volume.append(slider, this.nodes.volumeText);
    card.append(volume);

    const info = el('button', 'open-player', 'Open player');
    info.addEventListener('click', () => {
      const popup = this.config.media.find(m => m.entity === this.selected)?.popup;
      if (!popup) { moreInfo(this, this.selected); return; }
      history.pushState(null, '', `${location.pathname}${location.search}${popup.startsWith('#') ? popup : '#' + popup}`);
      window.dispatchEvent(new CustomEvent('location-changed', { detail: { replace: false } }));
    });
    card.append(info);

    this.root.replaceChildren(style, card);
  }

  private async call(service: string) {
    if (!validState(this.entity(this.selected)?.state) || !this.data) return;
    this.pending.add(this.selected); this.update();
    try { await this.data.callService('media_player', service, { entity_id: this.selected }); } catch { /* ignore */ }
    finally { this.pending.delete(this.selected); this.update(); }
  }

  private update() {
    if (!this.nodes.title || !this.data) return;
    const dark = this.config.appearance === 'auto' ? this.themeIsDark() : false;
    this.nodes.card.classList.toggle('dark', dark);
    this.nodes.card.classList.toggle('light', !dark);
    // Until the user picks a speaker, follow whichever one is playing.
    if (!this.chosen) {
      const playing = this.config.media.find(m => this.entity(m.entity)?.state === 'playing');
      if (playing) this.selected = playing.entity;
    }
    const e = this.entity(this.selected);
    const available = connected(this.data) && validState(e?.state);
    const playing = e?.state === 'playing';
    const hasContent = !!e?.attributes.media_title;
    this.nodes.title.textContent = e?.attributes.media_title || (!available ? 'Unavailable' : OFFISH.includes(e?.state || '') ? 'Player is off' : 'Nothing playing');
    this.nodes.artist.textContent = e?.attributes.media_artist || e?.attributes.media_album_name || this.config.media.find(m => m.entity === this.selected)?.name || '';
    for (const sb of this.speakers) {
      const on = sb.entity === this.selected;
      sb.button.classList.toggle('selected', on);
      sb.button.setAttribute('aria-checked', String(on));
      sb.button.classList.toggle('playing', this.entity(sb.entity)?.state === 'playing');
    }
    const pic = e?.attributes.entity_picture as string | undefined;
    const image = this.nodes.art as HTMLImageElement;
    image.hidden = !pic;
    if (pic && image.getAttribute('src') !== pic) image.src = pic;
    this.nodes.fallback.hidden = !!pic;
    const features = Number(e?.attributes.supported_features || 0);
    for (const [name, feature] of [['previous', 16], ['next', 32], ['play', playing ? 1 : 16384]] as const) {
      const control = this.nodes[name] as HTMLButtonElement;
      control.disabled = !available || this.pending.has(this.selected) || !(features & feature) || (!playing && !hasContent && e?.state !== 'paused');
    }
    this.nodes.play.replaceChildren(icon(playing ? 'mdi:pause' : 'mdi:play'));
    this.nodes.play.setAttribute('aria-label', playing ? 'Pause playback' : 'Resume playback');
    const slider = this.nodes.volume as HTMLInputElement;
    const volume = Math.round(Number(e?.attributes.volume_level || 0) * 100);
    slider.disabled = !available || !(features & 4);
    if (this.root.activeElement !== slider && !slider.matches(':active')) {
      slider.value = String(volume);
      this.nodes.volumeText.textContent = available ? volume + '%' : '—';
    }
    fillRanges(this.root);
  }
}
