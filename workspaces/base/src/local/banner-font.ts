import figlet from 'figlet';
import terrace from 'figlet/importable-fonts/Terrace.js';

// The banner needs one font of figlet's 330 (Terrace, 19 KB) and its engine (112 KB), but the
// package is 21 MB, and it reached every application through `@leyyo/cli-runner` (nvl-1063). The
// build bundles this module with the two inlined (`commands/bundle-banner-font.cjs` of the repository), so `figlet`
// is a development dependency only; the font is parsed here and never read from a folder.
figlet.parseFont('Terrace', terrace);

/** figlet with the Terrace font loaded; the banner's only reader. */
export const bannerFiglet: typeof figlet = figlet;
