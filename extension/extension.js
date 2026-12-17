import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

const BASE_WIDTH = 192;
const BASE_HEIGHT = 208;
const DEFAULT_SCALE = 0.6;
const HOME_MARGIN_X = 24;
const FLOOR_MARGIN_Y = 8;
const TICK_MS = 33;
const CURSOR_IDLE_ROAM_MS = 120000;
const motion_scale = 1.15;
const walk_speed = 26.19;
const walk_cooldown_ms = 8 * 60 * 1000;
const GRAVITY = 1450;
const SPRITE_LOAD_BATCH_SIZE = 3;
const SPRITE_LOAD_BATCH_MS = 55;
const LOOK_ENTER_RADIUS = 360;
const LOOK_EXIT_RADIUS = 440;
const LOOK_STILL_TIMEOUT_MS = 3500;
const LOOK_TURN_STEP_MS = 45;

function load_animations(path) {
    const [, bytes] = GLib.file_get_contents(GLib.build_filenamev([path, 'animaciones.json']));
    const {animations, sprite_sequences} = JSON.parse(new TextDecoder().decode(bytes));
    for (const def of Object.values(animations)) {
        def.count = def.columns.length;
        def.duration = def.durations_ms.reduce((total, ms) => total + ms, 0);
        if (def.stride_px)
            def.walk_rate = walk_speed * def.duration / (1000 * def.stride_px * motion_scale);
    }
    for (const [name, sequence] of Object.entries(sprite_sequences)) {
        animations[name] = {
            ...sequence,
            count: sequence.frames,
            manual: sequence.selection === 'cursor_direction',
        };
    }
    return animations;
}

const SIZE_PRESETS = [
    {label: 'Muy pequeño (96 px)', scale: 0.5},
    {label: 'Pequeño (115 px)', scale: 0.6},
    {label: 'Mediano (154 px)', scale: 0.8},
    {label: 'Grande (192 px)', scale: 1.0},
];

function randRange(min, max) {
    return min + Math.random() * (max - min);
}

const BibiIndicator = GObject.registerClass(
class BibiIndicator extends PanelMenu.Button {
    _init(controller) {
        super._init(0.0, 'Bibi Desktop Pet');
        this._controller = controller;

        const label = new St.Label({
            text: 'Bibi',
            y_align: Clutter.ActorAlign.CENTER,
            style_class: 'panel-button-label',
        });
        this.add_child(label);

        this._visibleItem = new PopupMenu.PopupSwitchMenuItem('Mostrar a Bibi', true);
        this._visibleItem.connect('toggled', (_item, state) => {
            this._controller.setVisible(state);
        });
        this.menu.addMenuItem(this._visibleItem);

        this._followItem = new PopupMenu.PopupSwitchMenuItem('Seguir cursor siempre', false);
        this._followItem.connect('toggled', (_item, state) => {
            this._controller.setAlwaysFollow(state);
        });
        this.menu.addMenuItem(this._followItem);

        this._lookItem = new PopupMenu.PopupSwitchMenuItem('Mirar el cursor de cerca', true);
        this._lookItem.connect('toggled', (_item, state) => {
            this._controller.setLookAtCursor(state);
        });
        this.menu.addMenuItem(this._lookItem);

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        const actionsSection = new PopupMenu.PopupSubMenuMenuItem('Acciones de Bibi');
        const actions = [
            ['Volver a esquina derecha', () => this._controller.goHome()],
            ['Dormir', () => this._controller.playOneShot('sleeping', 45000)],
            ...[
                ['Acicalarse', 'grooming'],
                ['Estirarse', 'stretch'],
                ['Bostezar', 'yawn'],
                ['Olfatear', 'sniff'],
                ['Ponerse alerta', 'alert'],
                ['Parpadear despacio', 'slow_blink'],
                ['Mover las orejas', 'ear_twitch'],
            ].map(([label, name]) => [label, () => controller.playOneShot(name)]),
            ['Saludar', () => this._controller.playOneShot('waving', 2200)],
            ['Jugar / Saltar', () => this._controller.triggerJump()],
            ['Trabajar en laptop', () => this._controller.playOneShot('running', 18000)],
            ['Inspeccionar', () => this._controller.playOneShot('review', 6000)],
            ['Quedarse atenta', () => this._controller.playOneShot('waiting', 8000)],
            ['Explorar pantalla ahora', () => this._controller.startFreeRoam()],
        ];

        for (const [title, handler] of actions) {
            const item = new PopupMenu.PopupMenuItem(title);
            item.connect('activate', handler);
            actionsSection.menu.addMenuItem(item);
        }
        this.menu.addMenuItem(actionsSection);

        const sizeSection = new PopupMenu.PopupSubMenuMenuItem('Tamaño');
        this._sizeItems = [];
        for (const preset of SIZE_PRESETS) {
            const item = new PopupMenu.PopupMenuItem(preset.label);
            item.connect('activate', () => {
                this._controller.setScale(preset.scale);
                this._updateSizeOrnament(preset.scale);
            });
            sizeSection.menu.addMenuItem(item);
            this._sizeItems.push({item, scale: preset.scale});
        }
        this._updateSizeOrnament(DEFAULT_SCALE);
        this.menu.addMenuItem(sizeSection);
    }

    _updateSizeOrnament(activeScale) {
        for (const entry of this._sizeItems) {
            const isActive = Math.abs(entry.scale - activeScale) < 0.01;
            entry.item.setOrnament(
                isActive ? PopupMenu.Ornament.DOT : PopupMenu.Ornament.NONE
            );
        }
    }
});

class BibiPetController {
    constructor(extensionPath) {
        this._extensionPath = extensionPath;
        this._animations = load_animations(extensionPath);
        this._direction = 0;
        this._after_wake = null;
        this._manual_roam = false;
        this._textures = new Map();
        this._loaderActors = [];
        this._loadQueue = [];
        this._loadBatchId = 0;

        this._scale = DEFAULT_SCALE;
        this._visible = true;
        this._alwaysFollow = false;
        this._lookAtCursor = true;

        // sprite animation state
        this._animState = 'idle';
        this._frameIndex = 0;
        this._frameElapsedMs = 0;

        // 16-direction head tracking state
        this._isLookingAtCursor = false;
        this._lookIndex = 0;
        this._lookTurnElapsedMs = 0;
        this._preLookAnim = 'idle';

        // physics and position
        this._x = 0;
        this._y = 0;
        this._vy = 0;
        this._isFalling = false;

        // calm feline autonomous state
        this._mode = 'home-rest';
        this._modeTimerMs = 2000;
        this._targetX = 0;
        this._targetY = 0;
        this._freeRoamActive = false;
        this._walk_cooldown = 0;

        // pointer and interaction tracking
        this._lastPointerX = -1;
        this._lastPointerY = -1;
        this._cursorIdleMs = 0;
        this._lastHoverReactMs = 0;
        this._recentClicks = [];

        // drag state
        this._isPointerDown = false;
        this._isDragging = false;
        this._dragStartX = 0;
        this._dragStartY = 0;
        this._actorStartX = 0;
        this._actorStartY = 0;
        this._stageMotionId = 0;
        this._stageReleaseId = 0;

        // lifecycle handles
        this._tickId = 0;
        this._monitorsChangedId = 0;
        this._lastTickUs = 0;
        this._actor = null;
        this._indicator = null;
    }

    enable() {
        this._createActor();
        this._placeAtHome();
        this._startStaggeredSpriteLoading();

        this._indicator = new BibiIndicator(this);
        Main.panel.addToStatusArea('bibi-pet-indicator', this._indicator, 1, 'right');

        this._monitorsChangedId = Main.layoutManager.connect('monitors-changed', () => {
            this._clampToWorkArea();
            if (!this._isDragging)
                this.goHome();
        });

        const [px, py] = global.get_pointer();
        this._lastPointerX = px;
        this._lastPointerY = py;
        this._lastTickUs = GLib.get_monotonic_time();

        this._tickId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, TICK_MS, () => {
            this._onTick();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _stop_timers() {
        if (this._tickId) {
            GLib.Source.remove(this._tickId);
            this._tickId = 0;
        }

        if (this._loadBatchId) {
            GLib.Source.remove(this._loadBatchId);
            this._loadBatchId = 0;
        }
        this._loadQueue = [];
    }

    disable() {
        this._stop_timers();
        this._disconnectStageDrag();

        if (this._monitorsChangedId) {
            Main.layoutManager.disconnect(this._monitorsChangedId);
            this._monitorsChangedId = 0;
        }

        if (this._indicator) {
            this._indicator.destroy();
            this._indicator = null;
        }

        if (this._actor) {
            Main.layoutManager.removeChrome(this._actor);
            this._actor.destroy();
            this._actor = null;
        }

        for (const actor of this._loaderActors) {
            actor.disconnectObject(this);
            actor.destroy();
        }
        this._loaderActors = [];
        this._textures.clear();
    }

    setVisible(visible) {
        this._visible = visible;
        if (!this._actor)
            return;

        if (visible) {
            this._actor.show();
            this._applyCurrentFrame();
        } else {
            this._actor.hide();
        }
    }

    setAlwaysFollow(enabled) {
        this._alwaysFollow = enabled;
        if (enabled) {
            if (this._wake_before(() => this.setAlwaysFollow(this._alwaysFollow)))
                return;
            this._freeRoamActive = false;
            this._mode = 'chase-cursor';
            this._modeTimerMs = 8000;
        } else {
            this.goHome();
        }
    }

    setLookAtCursor(enabled) {
        this._lookAtCursor = enabled;
        if (!enabled && this._isLookingAtCursor)
            this._stopLookingAtCursor();
    }

    setScale(scale) {
        const oldHeight = this._height;
        const oldWidth = this._width;
        this._scale = scale;
        if (!this._actor)
            return;

        this._actor.set_size(this._width, this._height);
        this._applyCurrentFrame();
        if (this._freeRoamActive)
            this._pickFreeRoamDestination();
        // keep feet grounded and right-edge aligned when resizing
        this._y += oldHeight - this._height;
        this._x += oldWidth - this._width;
        this._clampToWorkArea();
        this._syncActorPosition();
    }

    _wake_before(action) {
        if (!['lie_down', 'sleeping', 'wake_up'].includes(this._animState))
            return false;

        this._after_wake = action;
        if (this._animState === 'sleeping')
            this._begin_action('wake_up');
        return true;
    }

    goHome() {
        if (this._wake_before(() => this.goHome()))
            return;
        this._cursorIdleMs = 0;
        this._stopLookingAtCursor(false);
        this._freeRoamActive = false;
        const home = this._getHomeCoords();
        this._targetX = home.x;
        this._targetY = home.y;
        this._mode = 'returning-home';
    }

    startFreeRoam(manual = true) {
        if (this._wake_before(() => this.startFreeRoam(manual)))
            return;
        this._walk_cooldown = walk_cooldown_ms;
        this._manual_roam = manual;
        this._stopLookingAtCursor(false);
        this._freeRoamActive = true;
        this._pickFreeRoamDestination();
    }

    playOneShot(name, duration) {
        if (this._isDragging || this._isFalling || this._animState === 'jump')
            return;
        if (this._wake_before(() => this.playOneShot(name, duration)))
            return;
        this._freeRoamActive = false;
        if (name === 'sleeping') {
            this._sleep_ms = duration;
            this._begin_action('lie_down');
        } else {
            this._begin_action(name, duration);
        }
    }

    _begin_action(name, duration) {
        this._stopLookingAtCursor(false);
        this._mode = 'oneshot';
        this._modeTimerMs = duration ?? this._animations[name].duration;
        this._setAnim(name, true);
    }

    _finish_action() {
        if (this._animState === 'lie_down') {
            if (this._after_wake)
                this._begin_action('wake_up');
            else
                this._begin_action('sleeping', this._sleep_ms);
            return;
        }
        if (this._animState === 'sleeping') {
            this._begin_action('wake_up');
            return;
        }
        this._setAnim('idle');
        const next = this._after_wake;
        this._after_wake = null;
        if (next)
            next();
        else if (!this._isNearHome())
            this.goHome();
        else
            this._enterHomeRest();
    }

    triggerJump() {
        this.playOneShot('jump');
    }

    get _width() {
        return Math.round(BASE_WIDTH * this._scale);
    }

    get _height() {
        return Math.round(BASE_HEIGHT * this._scale);
    }

    _getWorkArea() {
        const monitorIndex = Main.layoutManager.primaryIndex;
        return Main.layoutManager.getWorkAreaForMonitor(monitorIndex);
    }

    _getHomeCoords() {
        const wa = this._getWorkArea();
        return {
            x: wa.x + wa.width - this._width - HOME_MARGIN_X,
            y: wa.y + wa.height - this._height - FLOOR_MARGIN_Y,
        };
    }

    _getFloorY() {
        const wa = this._getWorkArea();
        return wa.y + wa.height - this._height - FLOOR_MARGIN_Y;
    }

    _startStaggeredSpriteLoading() {
        // initialize texture maps and queue frames so glycin-image-rs is never flooded at startup
        for (const [stateName, def] of Object.entries(this._animations)) {
            const count = def.strip ? 1 : def.count;
            this._textures.set(stateName, new Array(count).fill(null));
            for (let index = 0; index < count; index++)
                this._loadQueue.push({stateName, index});
        }

        this._loadNextSpriteBatch();
        this._loadBatchId = GLib.timeout_add(GLib.PRIORITY_LOW, SPRITE_LOAD_BATCH_MS, () => {
            if (this._loadQueue.length === 0) {
                this._loadBatchId = 0;
                return GLib.SOURCE_REMOVE;
            }
            this._loadNextSpriteBatch();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _loadNextSpriteBatch() {
        const textureCache = St.TextureCache.get_default();
        const themeContext = St.ThemeContext.get_for_stage(global.stage);
        const scaleFactor = themeContext.scale_factor || 1;

        for (let n = 0; n < SPRITE_LOAD_BATCH_SIZE && this._loadQueue.length > 0; n++) {
            const {stateName, index} = this._loadQueue.shift();
            const frames = this._textures.get(stateName);
            const filename = `${String(index).padStart(2, '0')}.png`;
            const def = this._animations[stateName];
            const relative = def.strip ?? `sprites/${stateName}/${filename}`;
            const filePath = GLib.build_filenamev([this._extensionPath, relative]);
            const file = Gio.File.new_for_path(filePath);
            const loader = textureCache.load_file_async(
                file,
                BASE_WIDTH * (def.strip ? def.count : 1),
                BASE_HEIGHT,
                def.strip ? 1 : scaleFactor,
                1.0
            );

            loader.connectObject('notify::content', () => {
                if (loader.content) {
                    frames[index] = loader.content;
                    if (this._animState === stateName && (def.strip || this._frameIndex === index))
                        this._applyCurrentFrame();
                }
            }, this);

            if (loader.content) {
                frames[index] = loader.content;
                if (this._animState === stateName && (def.strip || this._frameIndex === index))
                    this._applyCurrentFrame();
            }

            this._loaderActors.push(loader);
        }
    }

    _createActor() {
        this._actor = new Clutter.Actor({
            name: 'bibi-pet-actor',
            width: this._width,
            height: this._height,
            reactive: true,
            clip_to_allocation: true,
        });
        this._actor.set_pivot_point(0.5, 199 / BASE_HEIGHT);
        this._actor.connect('destroy', () => {
            this._actor = null;
            this._sprite = null;
            this._stop_timers();
        });
        this._sprite = new Clutter.Actor({reactive: false});
        this._actor.add_child(this._sprite);

        this._actor.connect('button-press-event', (_actor, event) => {
            return this._onButtonPress(event);
        });

        this._actor.connect('enter-event', () => {
            this._onPointerEnter();
            return Clutter.EVENT_PROPAGATE;
        });

        Main.layoutManager.addTopChrome(this._actor, {
            trackFullscreen: true,
        });
    }

    _placeAtHome() {
        const home = this._getHomeCoords();
        this._x = home.x;
        this._y = home.y;
        this._syncActorPosition();
        this._enterHomeRest();
    }

    _syncActorPosition() {
        if (!this._actor)
            return;

        this._actor.set_position(Math.round(this._x), Math.round(this._y));
    }

    _clampToWorkArea() {
        const wa = this._getWorkArea();
        const minX = wa.x + 8;
        const maxX = Math.max(minX, wa.x + wa.width - this._width - 8);
        const minY = wa.y + 8;
        const maxY = Math.max(minY, wa.y + wa.height - this._height - FLOOR_MARGIN_Y);

        this._x = Math.min(Math.max(this._x, minX), maxX);
        this._y = Math.min(Math.max(this._y, minY), maxY);
        this._syncActorPosition();
    }

    _setAnim(stateName, restart = false) {
        if (!this._animations[stateName])
            return;

        if (restart || this._animState !== stateName) {
            const moving = stateName.startsWith('walk_') || stateName.startsWith('turn_');
            const scale = moving ? motion_scale : 1;
            this._actor.set_scale(scale, scale);
            if (!moving)
                this._direction = 0;
            this._animState = stateName;
            this._frameIndex = 0;
            this._frameElapsedMs = 0;
            this._applyCurrentFrame();
        }
    }

    _applyCurrentFrame() {
        if (!this._actor)
            return;

        const frames = this._textures.get(this._animState);
        if (!frames || frames.length === 0)
            return;

        const def = this._animations[this._animState];
        const content = frames[def.strip ? 0 : this._frameIndex];
        if (!content)
            return;
        const column = def.strip ? def.columns[this._frameIndex] : 0;
        this._sprite.set_size(this._width * (def.strip ? def.count : 1), this._height);
        this._sprite.set_position(-column * this._width, 0);
        this._sprite.content = content;
    }

    _onPointerEnter() {
        if (this._isDragging || this._isFalling || this._animState === 'jump')
            return;

        // when 16-direction cursor gaze is active, let Bibi naturally turn her head instead
        if (this._lookAtCursor)
            return;

        const nowMs = Math.floor(GLib.get_monotonic_time() / 1000);
        // subtle reaction on hover with a generous cooldown so Bibi stays calm
        if (nowMs - this._lastHoverReactMs < 22000)
            return;

        if (this._mode === 'home-rest' && this._animState === 'idle') {
            this._lastHoverReactMs = nowMs;
            this.playOneShot('ear_twitch');
        }
    }

    _onButtonPress(event) {
        const button = event.get_button();

        if (button === Clutter.BUTTON_SECONDARY) {
            if (this._indicator)
                this._indicator.menu.toggle();
            return Clutter.EVENT_STOP;
        }

        if (button === Clutter.BUTTON_MIDDLE) {
            this.triggerJump();
            return Clutter.EVENT_STOP;
        }

        if (button !== Clutter.BUTTON_PRIMARY)
            return Clutter.EVENT_PROPAGATE;

        const [stageX, stageY] = event.get_coords();
        this._isPointerDown = true;
        this._isDragging = false;
        this._dragStartX = stageX;
        this._dragStartY = stageY;
        this._actorStartX = this._x;
        this._actorStartY = this._y;

        this._stageMotionId = global.stage.connect('motion-event', (_stage, motionEvent) => {
            if (!this._isPointerDown)
                return Clutter.EVENT_PROPAGATE;

            const [mx, my] = motionEvent.get_coords();
            const dx = mx - this._dragStartX;
            const dy = my - this._dragStartY;

            if (!this._isDragging && Math.hypot(dx, dy) > 8) {
                this._stopLookingAtCursor(false);
                this._isDragging = true;
                this._after_wake = null;
                this._isFalling = false;
                this._freeRoamActive = false;
                this._mode = 'dragging';
                this._setAnim('alert');
            }

            if (this._isDragging) {
                this._x = this._actorStartX + dx;
                this._y = this._actorStartY + dy;
                this._clampToWorkArea();
            }
            return Clutter.EVENT_STOP;
        });

        this._stageReleaseId = global.stage.connect('button-release-event', () => {
            this._onPointerRelease();
            return Clutter.EVENT_PROPAGATE;
        });

        return Clutter.EVENT_STOP;
    }

    _disconnectStageDrag() {
        if (this._stageMotionId) {
            global.stage.disconnect(this._stageMotionId);
            this._stageMotionId = 0;
        }
        if (this._stageReleaseId) {
            global.stage.disconnect(this._stageReleaseId);
            this._stageReleaseId = 0;
        }
    }

    _onPointerRelease() {
        const wasDragging = this._isDragging;
        this._isPointerDown = false;
        this._isDragging = false;
        this._disconnectStageDrag();

        if (wasDragging) {
            const floorY = this._getFloorY();
            if (this._y < floorY - 12) {
                this._isFalling = true;
                this._vy = 0;
                this._mode = 'falling';
                this._setAnim('alert');
            } else {
                this._y = floorY;
                this._syncActorPosition();
                // cats get mildly annoyed when picked up and moved
                this._mode = 'post-drop';
                this._modeTimerMs = 2200;
                this._setAnim('failed');
            }
            return;
        }

        if (this._wake_before(() => this.goHome()))
            return;

        const now = GLib.get_monotonic_time() / 1000;
        this._recentClicks = this._recentClicks.filter(t => now - t < 5000);
        this._recentClicks.push(now);
        if (this._recentClicks.length >= 4) {
            this._recentClicks = [];
            this.playOneShot('failed', 2600);
        } else {
            this.playOneShot(Math.random() < 0.7 ? 'slow_blink' : 'ear_twitch');
        }
    }

    _onTick() {
        const nowUs = GLib.get_monotonic_time();
        const dtMs = Math.min(100, Math.max(10, Math.round((nowUs - this._lastTickUs) / 1000)));
        this._lastTickUs = nowUs;

        if (!this._visible || !this._actor)
            return;

        this._updatePointerIdle(dtMs);
        this._updateAnimation(dtMs);
        this._updateBehavior(dtMs);
        this._updateCursorGaze(dtMs);
    }

    _canLookAtCursorNow() {
        if (!this._lookAtCursor || this._isDragging || this._animState === 'jump' || this._isFalling)
            return false;

        return ['home-rest', 'roam-pause', 'chase-cursor'].includes(this._mode)
            && ['idle', 'look'].includes(this._animState);
    }

    _getHeadCenter() {
        return {
            x: this._x + this._width * 0.48,
            y: this._y + this._height * 0.28,
        };
    }

    _computeLookIndex(px, py) {
        const head = this._getHeadCenter();
        const dx = px - head.x;
        const dy = py - head.y;
        const dist = Math.hypot(dx, dy);
        if (dist < 24)
            return this._lookIndex;

        // 0 deg is straight up, increasing clockwise in 16 steps of 22.5 deg
        let deg = (Math.atan2(dx, -dy) * 180) / Math.PI;
        if (deg < 0)
            deg += 360;
        return Math.round(deg / 22.5) % 16;
    }

    _stopLookingAtCursor(restoreAnim = true) {
        if (!this._isLookingAtCursor)
            return;

        this._isLookingAtCursor = false;
        this._lookTurnElapsedMs = 0;
        if (restoreAnim && this._animState === 'look')
            this._setAnim(this._preLookAnim || 'idle');
    }

    _updateCursorGaze(dtMs) {
        const lookFrames = this._textures.get('look');
        if (!lookFrames || !lookFrames.every(Boolean))
            return;

        if (!this._canLookAtCursorNow()) {
            this._stopLookingAtCursor(false);
            return;
        }

        const [px, py] = global.get_pointer();
        const head = this._getHeadCenter();
        const dist = Math.hypot(px - head.x, py - head.y);
        const radius = this._isLookingAtCursor ? LOOK_EXIT_RADIUS : LOOK_ENTER_RADIUS;
        const cursorRecentlyMoved = this._cursorIdleMs < LOOK_STILL_TIMEOUT_MS;

        if (dist <= radius && cursorRecentlyMoved) {
            const targetIndex = this._computeLookIndex(px, py);

            if (!this._isLookingAtCursor) {
                this._preLookAnim = this._animState === 'look' ? 'idle' : this._animState;
                this._isLookingAtCursor = true;
                this._lookIndex = targetIndex;
                this._lookTurnElapsedMs = 0;
                this._animState = 'look';
                this._frameIndex = this._lookIndex;
                this._frameElapsedMs = 0;
                this._applyCurrentFrame();
                return;
            }

            // step smoothly along the shortest arc around the 16-direction circle
            if (this._lookIndex !== targetIndex) {
                this._lookTurnElapsedMs += dtMs;
                if (this._lookTurnElapsedMs >= LOOK_TURN_STEP_MS) {
                    this._lookTurnElapsedMs = 0;
                    const diff = (targetIndex - this._lookIndex + 16) % 16;
                    const step = diff <= 8 ? 1 : -1;
                    this._lookIndex = (this._lookIndex + step + 16) % 16;
                    this._frameIndex = this._lookIndex;
                    this._applyCurrentFrame();
                }
            }
        } else if (this._isLookingAtCursor) {
            this._stopLookingAtCursor(true);
        }
    }

    _updatePointerIdle(dtMs) {
        const [px, py] = global.get_pointer();
        const moved = Math.hypot(px - this._lastPointerX, py - this._lastPointerY) > 4;

        if (moved) {
            this._lastPointerX = px;
            this._lastPointerY = py;
            this._cursorIdleMs = 0;

            if (this._freeRoamActive && !this._manual_roam)
                this.goHome();
        } else if (!this._isDragging) {
            this._cursorIdleMs += dtMs;
            if (this._mode === 'home-rest' && !this._alwaysFollow && this._walk_cooldown === 0 &&
                this._cursorIdleMs >= CURSOR_IDLE_ROAM_MS)
                this.startFreeRoam(false);
        }
    }

    _updateAnimation(dtMs) {
        const def = this._animations[this._animState];
        if (def.manual)
            return;
        this._frameElapsedMs += dtMs * (def.walk_rate ?? 1);
        while (true) {
            const duration = def.durations_ms?.[this._frameIndex] ?? 1000 / def.fps;
            if (this._frameElapsedMs < duration)
                return;
            if (def.loop === false && this._frameIndex === def.count - 1)
                return;
            this._frameElapsedMs -= duration;
            this._frameIndex = (this._frameIndex + 1) % def.count;
            this._applyCurrentFrame();
        }
    }

    _updateBehavior(dtMs) {
        const dtSec = dtMs / 1000;
        const floorY = this._getFloorY();

        if (this._isDragging)
            return;

        if (this._isFalling) {
            this._vy += GRAVITY * dtSec;
            this._y += this._vy * dtSec;
            if (this._y >= floorY) {
                this._y = floorY;
                this._isFalling = false;
                this._mode = 'post-drop';
                this._modeTimerMs = 1500;
                this._setAnim('failed');
            }
            this._syncActorPosition();
            return;
        }

        this._walk_cooldown = Math.max(0, this._walk_cooldown - dtMs);
        this._modeTimerMs -= dtMs;
        if (this._mode === 'oneshot') {
            if (this._modeTimerMs <= 0)
                this._finish_action();
            return;
        }
        if (this._freeRoamActive) {
            this._stepFreeRoam(dtSec);
            return;
        }
        if (this._alwaysFollow && this._mode === 'home-rest')
            this._mode = 'chase-cursor';

        switch (this._mode) {
        case 'post-drop':
            if (this._modeTimerMs <= 0)
                this.goHome();
            break;

        case 'returning-home': {
            const home = this._getHomeCoords();
            const arrived = this._moveToward(home.x, home.y, dtSec);
            if (arrived) {
                this._x = home.x;
                this._y = home.y;
                this._syncActorPosition();
                this._enterHomeRest();
            }
            break;
        }

        case 'chase-cursor':
            this._stepChaseCursor(dtSec, !this._alwaysFollow);
            break;

        case 'home-rest':
        default:
            // pause autonomous state changes while actively watching the user's cursor
            if (this._isLookingAtCursor)
                break;
            if (this._modeTimerMs <= 0)
                this._decideNextAutonomousAction();
            break;
        }
    }

    _isNearHome() {
        const home = this._getHomeCoords();
        return Math.hypot(this._x - home.x, this._y - home.y) < 28;
    }

    _enterHomeRest() {
        this._mode = 'home-rest';
        this._setAnim('idle');
        this._modeTimerMs = randRange(18000, 42000);
    }

    _decideNextAutonomousAction() {
        const roll = Math.random();

        if (roll < 0.30) {
            this.playOneShot('sleeping', randRange(35000, 85000));
            return;
        }
        if (roll < 0.94 || this._walk_cooldown > 0) {
            const actions = ['grooming', 'slow_blink', 'ear_twitch', 'stretch', 'yawn', 'sniff', 'alert', 'jump'];
            this.playOneShot(actions[Math.floor(Math.random() * actions.length)]);
            return;
        }
        if (roll < 0.99) {
            this.startFreeRoam(false);
        } else {
            this._walk_cooldown = walk_cooldown_ms;
            this._mode = 'chase-cursor';
            this._modeTimerMs = randRange(3000, 5000);
        }
    }

    _stepChaseCursor(dtSec, timeLimited) {
        const wa = this._getWorkArea();
        const floorY = this._getFloorY();
        const [px] = global.get_pointer();

        const offsetX = px > this._x + this._width * 0.5 ? -this._width - 24 : 36;
        const desiredX = Math.min(
            Math.max(px + offsetX, wa.x + 12),
            wa.x + wa.width - this._width - 12
        );
        const desiredY = floorY;
        const distX = Math.abs(desiredX - this._x);

        if (distX > 22) {
            this._moveToward(desiredX, desiredY, dtSec);
        } else if (this._animState !== 'look') {
            this._setAnim('idle');
        }

        if (timeLimited && this._modeTimerMs <= 0)
            this.goHome();
    }

    _pickFreeRoamDestination() {
        const wa = this._getWorkArea();
        const distance = this._width * (this._manual_roam ? randRange(1.5, 2.5) : randRange(0.5, 0.9));
        const min_x = wa.x + 8;
        const max_x = wa.x + wa.width - this._width - 8;
        const direction = this._x - min_x >= distance ? -1 : 1;
        this._targetX = Math.min(max_x, this._x + distance * direction);
        this._targetY = this._getFloorY();
        this._mode = 'roam-move';
    }

    _stepFreeRoam(dtSec) {
        if (this._mode === 'roam-move') {
            if (this._moveToward(this._targetX, this._targetY, dtSec)) {
                this._mode = 'roam-pause';
                this._modeTimerMs = randRange(6000, 15000);
                this._setAnim('idle');
            }
        } else if (this._modeTimerMs <= 0) {
            this.goHome();
        }
    }

    _moveToward(targetX, targetY, dtSec) {
        const area = this._getWorkArea();
        const margin = Math.ceil(this._width * (motion_scale - 1) / 2);
        targetX = Math.max(area.x + margin, Math.min(targetX, area.x + area.width - this._width - margin));
        const dx = targetX - this._x;
        const dy = targetY - this._y;
        const dist = Math.hypot(dx, dy);

        if (dist <= 0.5) {
            this._x = targetX;
            this._y = targetY;
            this._syncActorPosition();
            return true;
        }

        this._stopLookingAtCursor(false);
        const direction = Math.abs(dx) > 1 ? Math.sign(dx) : this._direction || 1;
        if (this._animState.startsWith('turn_')) {
            this._turn_ms -= dtSec * 1000;
            if (this._turn_ms > 0)
                return false;
            this._setAnim(this._direction > 0 ? 'walk_right' : 'walk_left');
        }
        if (this._direction && direction !== this._direction) {
            this._direction = direction;
            this._setAnim(direction > 0 ? 'turn_right' : 'turn_left');
            this._turn_ms = this._animations[this._animState].duration;
            return false;
        }
        this._direction = direction;
        this._setAnim(direction > 0 ? 'walk_right' : 'walk_left');
        const speed = walk_speed * this._scale;
        const step = Math.min(dist, speed * dtSec);
        this._x += (dx / dist) * step;
        this._y += (dy / dist) * step;

        this._syncActorPosition();
        return false;
    }
}

export default class BibiPetExtension extends Extension {
    enable() {
        this._controller = new BibiPetController(this.path);
        this._controller.enable();
    }

    disable() {
        if (this._controller) {
            this._controller.disable();
            this._controller = null;
        }
    }
}
