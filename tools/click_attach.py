import sys
sys.path.insert(0, "/Users/elbsferreiranobre/Library/Application Support/com.nigevolution.computer-use-agent")
import safari_dom, time

js = """
(() => {
    const attachBtn = document.querySelector("#main footer button[aria-label='Anexar']");
    if (!attachBtn) return "Sem botao anexar";
    attachBtn.click();
    return "Clicou em Anexar";
})()
"""
res = safari_dom.eval_script(url_contains="web.whatsapp.com", script=js)
print(res["result"]["data"])
time.sleep(1)

js2 = """
(() => {
    const inputs = Array.from(document.querySelectorAll("input[type='file']")).map(i => ({
        accept: i.accept,
        outerHTML: i.outerHTML
    }));
    const menuItems = Array.from(document.querySelectorAll("li, div[role='button']")).filter(el => {
        return el.innerText && (el.innerText.includes("Documento") || el.innerText.includes("Fotos") || el.innerText.includes("Vídeos"));
    }).map(el => el.innerText.trim());
    return { inputs, menuItems };
})()
"""
res2 = safari_dom.eval_script(url_contains="web.whatsapp.com", script=js2)
print(res2["result"]["data"])
