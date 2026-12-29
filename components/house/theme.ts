// Runs before the first paint, so a dark page never flashes white. Put it in the root layout's <head>
// and give <html> suppressHydrationWarning. A saved choice wins, otherwise the page follows the computer.
export const themeKey = "theme"
export const themeScript = `(function(){var root=document.documentElement,system=matchMedia("(prefers-color-scheme: dark)");function apply(){var saved=null;try{saved=localStorage.getItem("${themeKey}")}catch(e){}root.classList.toggle("dark",saved?saved==="dark":system.matches)}apply();system.addEventListener("change",apply);addEventListener("storage",function(e){if(e.key==="${themeKey}")apply()})})()`
