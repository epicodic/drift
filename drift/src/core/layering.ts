// Which KWin layer flag a managed window carries (docs: 2026-12-16-free-floating-rows-design). Pure and
// KWin-free; runtime/layering.ts applies the result.

/** `tiledKeepBelow` pins tiled windows below; `floatingKeepAbove` pins free-floating windows above. */
export type FloatingLayering = 'tiledKeepBelow' | 'floatingKeepAbove';

/** The role Drift gives a managed window. */
export type WindowRole = 'tiled' | 'floating';

export interface LayerFlags {
    readonly keepBelow: boolean;
    readonly keepAbove: boolean;
}

/** Maps the `floatingLayering` UInt setting: 1 is `floatingKeepAbove`, any other value `tiledKeepBelow`. */
export function toFloatingLayering(value: number): FloatingLayering {
    return value === 1 ? 'floatingKeepAbove' : 'tiledKeepBelow';
}

/** The flags Drift wants on a window of `role`. A fullscreen or maximized tiled window never keeps below:
 * KWin ranks keepBelow above active fullscreen, so it would stay under normal windows. */
export function layerFlags(layering: FloatingLayering, role: WindowRole, fullScreenOrMaximized: boolean): LayerFlags {
    if (role === 'tiled') {
        return { keepBelow: layering === 'tiledKeepBelow' && !fullScreenOrMaximized, keepAbove: false };
    }
    return { keepBelow: false, keepAbove: layering === 'floatingKeepAbove' };
}
