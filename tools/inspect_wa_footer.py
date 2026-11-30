import sys
sys.path.insert(0, "/Users/elbsferreiranobre/Library/Application Support/com.nigevolution.computer-use-agent")
import safari_dom

js = """
(() => {
    const footer = document.querySelector("#main footer");
    if (!footer) return "Sem footer";
    const buttons = Array.from(footer.querySelectorAll("button, div[role='button']")).map(b => ({
        ariaLabel: b.getAttribute("aria-label"),
        dataIcon: b.querySelector("span[data-icon]") ? b.querySelector("span[data-icon]").getAttribute("data-icon") : null,
        className: b.className
    }));
    return buttons;
})()
"""
res = safari_dom.eval_script(url_contains="web.whatsapp.com", script=js)
print(res["result"]["data"])
