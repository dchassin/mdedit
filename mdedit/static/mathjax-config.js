/* MathJax 3 settings for mdedit (a separate file: the page CSP forbids inline scripts).
 *
 * The full TeX build (static/mathjax/tex-svg-full.js) already contains every TeX
 * package, including ams (amsmath + amssymb), amscd, boldsymbol, cancel, mathtools,
 * mhchem and physics, so nothing is loaded at run time. Packages that would fetch
 * files or allow raw HTML/links are removed, and errors are reported (not hidden)
 * so that the equation editor can show them.
 */
window.MathJax = {
  loader: { load: [] },
  startup: {
    typeset: false,
    ready() {
      window.MathJax.startup.defaultReady();
      window.MathJax.startup.promise.then(() => document.dispatchEvent(new Event("mathjax-ready")));
    },
  },
  tex: {
    tags: "ams", // number equation, align, gather, multline ... like LaTeX with amsmath
    packages: { "[-]": ["require", "autoload", "html", "noerrors", "noundefined"] },
  },
  svg: { fontCache: "local" }, // each equation is a self-contained SVG (also in exported HTML)
  options: {
    enableMenu: false,
    menuOptions: { settings: { assistiveMml: false } },
  },
};
