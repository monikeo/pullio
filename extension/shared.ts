import type { Site } from './sites';

/** The few parts of the browser's extension interface that are used here. Firefox has them under the same name. */
declare global {
  const chrome: {
    runtime: { id?: string; onMessage: { addListener(listener: (message: unknown, sender: unknown, answer: (value: unknown) => void) => void): void } };
    storage: {
      local: { get<T extends object>(defaults: T): Promise<T>; set(values: object): Promise<void> };
      onChanged: { addListener(listener: () => void): void };
    };
    tabs: {
      query(filter: { active: boolean; currentWindow: boolean }): Promise<{ id: number }[]>;
      sendMessage(tab: number, message: unknown): Promise<unknown>;
      update(tab: number, changes: { url: string }): Promise<unknown>;
    };
  };
  /** The websites of this version. The build puts them here. */
  const __SITES__: Record<string, Pick<Site, 'name' | 'mixed'>>;
}

/** What the button's script tells the toolbar menu about its page. */
export interface Here {
  site: string;
  /** The page's link without tracking parts. Null when this is not the page of one video. */
  url: string | null;
}

/** Opens Pullio's small window with this link. Nothing downloads before a click there. */
export const offerLink = (url: string) => `pullio://offer?url=${encodeURIComponent(url)}`;

/** Websites on which someone has hidden the button. */
export const hiddenSites = async () => (await chrome.storage.local.get({ hidden: [] as string[] })).hidden;

export async function hideOn(site: string, isHidden: boolean) {
  const others = (await hiddenSites()).filter((name) => name !== site);
  await chrome.storage.local.set({ hidden: isHidden ? [...others, site] : others });
}

type Child = Node | string;

/** Makes an element without HTML text, which websites with strict rules refuse. */
export function make<K extends keyof HTMLElementTagNameMap>(tag: K, values: Partial<HTMLElementTagNameMap[K]> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const element = Object.assign(document.createElement(tag), values);
  element.append(...children);
  return element;
}

export function icon(size: number, viewBox: string, ...paths: Record<string, string>[]): SVGSVGElement {
  const svg = (name: string, values: Record<string, string>) => {
    const element = document.createElementNS('http://www.w3.org/2000/svg', name);
    for (const [key, value] of Object.entries(values)) element.setAttribute(key, value);
    return element;
  };
  const image = svg('svg', { viewBox, width: String(size), height: String(size), 'aria-hidden': 'true' }) as SVGSVGElement;
  image.append(...paths.map((path) => svg('path', path)));
  return image;
}

/** A simple drawing made of lines, in the color of the text. */
export const lines = (size: number, d: string) => icon(size, '0 0 24 24', { d, fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
export const CHECK = 'M5 12.5l4.5 4.5L19 7.5';
