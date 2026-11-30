'use strict';

// The SVG keeps one coordinate system for its map, tiles and measurements.
class CampusMapNavigation {
  constructor(svg, onView) {
    this.svg = svg;
    this.onView = onView;
    this.width = 800;
    this.height = 600;
    this.maxZoom = 6;
    this.home = {x: 0, y: 0, zoom: 1};
    this.view = this.target = this.home;
    this.pointers = new Map();
    this.motion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    svg.addEventListener('wheel', event => this.wheel(event), {passive: false});
    svg.addEventListener('pointerdown', event => this.down(event));
    svg.addEventListener('pointermove', event => this.move(event));
    for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      svg.addEventListener(name, event => this.up(event));
    }
    svg.addEventListener('pointerleave', event => {
      if (!svg.hasPointerCapture?.(event.pointerId)) this.up(event);
    });
    svg.addEventListener('click', event => {
      if (this.suppressClick && event.detail !== 0) {
        event.preventDefault();
        event.stopImmediatePropagation();
        this.suppressClick = false;
      }
    }, true);
    svg.addEventListener('keydown', event => this.key(event));
    if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => {
      if (this.enabled) this.onView(this.view.zoom, this.target.zoom);
    }).observe(svg);
  }

  enable(enabled) {
    if (!!this.enabled === enabled) return;
    this.enabled = enabled;
    this.svg.classList.toggle('interactive-map', enabled);
    this.svg.setAttribute('tabindex', enabled ? '0' : '-1');
    this.pointers.clear();
    this.dragging = this.suppressClick = false;
    this.svg.classList.toggle('map-dragging', false);
    this.stop();
    if (enabled) this.paint(this.home);
  }

  paint(view) {
    this.view = view;
    const {x, y, zoom} = view;
    this.svg.setAttribute('viewBox', `${x} ${y} ${this.width / zoom} ${this.height / zoom}`);
    this.onView(zoom, this.target.zoom);
  }

  bound(x, y, zoom) {
    return {x: Math.max(0, Math.min(x, this.width - this.width / zoom)),
      y: Math.max(0, Math.min(y, this.height - this.height / zoom)), zoom};
  }

  zoomAt(view, zoom, from, to = from) {
    const scale = Math.max(1, Math.min(zoom, this.maxZoom));
    return this.bound(view.x + this.width * (from.x / view.zoom - to.x / scale),
      view.y + this.height * (from.y / view.zoom - to.y / scale), scale);
  }

  fraction(point) {
    const box = this.svg.getBoundingClientRect();
    const scale = Math.min(box.width / this.width, box.height / this.height);
    const w = scale * this.width, h = scale * this.height;
    return {x: (point.x - box.left - (box.width - w) / 2) / w,
      y: (point.y - box.top - (box.height - h) / 2) / h};
  }

  stop() {
    if (this.frame !== undefined) window.cancelAnimationFrame(this.frame);
    this.frame = undefined;
    this.target = this.view;
  }

  animate(target) {
    if (!this.enabled) return;
    const start = this.view;
    this.stop();
    this.target = target;
    if (this.motion?.matches || !window.requestAnimationFrame) {
      this.paint(target);
      return;
    }
    const started = window.performance.now();
    const step = now => {
      const progress = Math.max(0, Math.min(1, (now - started) / 220));
      if (progress === 1) {
        this.frame = undefined;
        this.paint(target);
        return;
      }
      const ease = 1 - (1 - progress) ** 3;
      const blend = (a, b) => a + (b - a) * ease;
      // Interpolate the dimensions so the point under the zoom anchor stays put.
      this.paint({x: blend(start.x, target.x), y: blend(start.y, target.y),
        zoom: 1 / blend(1 / start.zoom, 1 / target.zoom)});
      this.frame = window.requestAnimationFrame(step);
    };
    this.frame = window.requestAnimationFrame(step);
  }

  reset(instant = false) {
    if (!this.enabled) return;
    if (instant) {
      this.stop();
      this.target = this.home;
      this.paint(this.home);
    } else this.animate(this.home);
  }

  zoomBy(factor) {
    this.animate(this.zoomAt(this.target, this.target.zoom * factor, {x: 0.5, y: 0.5}));
  }

  wheel(event) {
    if (!this.enabled || this.pointers.size) return;
    event.preventDefault();
    const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 480 : 1);
    const anchor = this.fraction({x: event.clientX, y: event.clientY});
    if (delta) this.animate(this.zoomAt(this.target, this.target.zoom * Math.exp(-delta * 0.002), anchor));
  }

  down(event) {
    if (!this.enabled || event.button !== 0 || this.pointers.size >= 2) return;
    if (!this.pointers.size) {
      this.suppressClick = false;
      this.stop();
    }
    this.pointers.set(event.pointerId, {x: event.clientX, y: event.clientY});
    this.beginGesture();
    if (this.pointers.size === 2) this.activateDrag();
  }

  gesture() {
    const [a, b] = this.pointers.values();
    return b ? {x: (a.x + b.x) / 2, y: (a.y + b.y) / 2,
      span: Math.hypot(a.x - b.x, a.y - b.y)} : a;
  }

  beginGesture() {
    this.startPoint = this.gesture();
    this.startView = this.view;
  }

  activateDrag() {
    this.dragging = this.suppressClick = true;
    this.svg.classList.toggle('map-dragging', true);
    for (const id of this.pointers.keys()) this.svg.setPointerCapture?.(id);
  }

  move(event) {
    if (!this.pointers.has(event.pointerId)) return;
    this.pointers.set(event.pointerId, {x: event.clientX, y: event.clientY});
    const point = this.gesture();
    if (!this.dragging) {
      if (Math.hypot(point.x - this.startPoint.x, point.y - this.startPoint.y) < 6) return;
      this.activateDrag();
    }
    const ratio = this.startPoint.span ? point.span / this.startPoint.span : 1;
    this.target = this.zoomAt(this.startView, this.startView.zoom * ratio,
      this.fraction(this.startPoint), this.fraction(point));
    this.paint(this.target);
  }

  up(event) {
    if (!this.pointers.delete(event.pointerId)) return;
    if (this.pointers.size) {
      this.beginGesture();
      return;
    }
    this.dragging = false;
    this.svg.classList.toggle('map-dragging', false);
  }

  key(event) {
    if (!this.enabled || event.altKey || event.ctrlKey || event.metaKey) return;
    const offsets = {ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1]};
    if (event.key === '+' || event.key === '=') this.zoomBy(1.4);
    else if (event.key === '-') this.zoomBy(1 / 1.4);
    else if (event.key === '0' || event.key === 'Home') this.reset();
    else if (offsets[event.key]) {
      const {x, y, zoom} = this.target;
      const [dx, dy] = offsets[event.key];
      this.animate(this.bound(x + dx * this.width / zoom * 0.15, y + dy * this.height / zoom * 0.15, zoom));
    } else return;
    event.preventDefault();
  }
}
