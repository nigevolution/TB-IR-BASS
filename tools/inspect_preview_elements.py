import sys
sys.path.insert(0, "/Users/elbsferreiranobre/Library/Application Support/com.nigevolution.computer-use-agent")
import safari_dom

js = """
(() => {
    const svgs = Array.from(document.querySelectorAll("svg")).map(s => {
        return {
            ariaLabel: s.getAttribute("aria-label"),
            parentRole: s.parentElement ? s.parentElement.getAttribute("role") : null,
            parentClass: s.parentElement ? s.parentElement.className : null
        };
    });
    const buttons = Array.from(document.querySelectorAll("div[role='button'], button")).map(b => ({
        ariaLabel: b.getAttribute("aria-label"),
        text: b.innerText.slice(0, 50),
        className: b.className
    }));
    return {
        totalButtons: buttons.length,
        buttonsWithAria: buttons.filter(b => b.ariaLabel),
        hasPreview: document.body.innerText.includes("Prévia indisponível") || document.body.innerText.includes("SADOWSKY_METROLINE")
    };
})()
"""
res = safari_dom.eval_script(url_contains="web.whatsapp.com", script=js)
print(res["result"]["data"])
