import figlet from 'figlet';
import ansiShadow from 'figlet/importable-fonts/ANSI Shadow.js';
import banner3 from 'figlet/importable-fonts/Banner3.js';
import colossal from 'figlet/importable-fonts/Colossal.js';

// The banner needs three fonts of figlet's 330 (Colossal, ANSI Shadow, Banner3) and its engine
// (112 KB), but the package is 21 MB, and it reached every application through `@leyyo/cli-runner`
// (nvl-1063). The build bundles this module with them inlined (esbuild in its `build` script), so
// `figlet` is a development dependency only; the fonts are parsed here and never read from a folder.
figlet.parseFont('Colossal', colossal);
figlet.parseFont('ANSI Shadow', ansiShadow);
figlet.parseFont('Banner3', banner3);

/** figlet with the fonts of the banner loaded; the banner's only reader. */
export const bannerFiglet: typeof figlet = figlet;
