import sys
sys.path.insert(0, "/Users/elbsferreiranobre/Library/Application Support/com.nigevolution.computer-use-agent")
import safari_dom, time

js = """
(() => {
    // Procura o botao de envio no canto inferior direito (icone de seta / aviao)
    const sendButtons = Array.from(document.querySelectorAll("span[data-icon='send'], div[role='button'][aria-label='Enviar'], button[aria-label='Enviar']"));
    for (const b of sendButtons) {
        let cur = b;
        while (cur && cur.tagName !== "BUTTON" && cur.getAttribute("role") !== "button" && cur.parentElement) {
            cur = cur.parentElement;
        }
        if (cur) {
            cur.click();
            return "Clicou no botao de envio da previa";
        }
    }
    
    // Fallback: busca pelo ultimo botao na tela
    const allBtns = Array.from(document.querySelectorAll("div[role='button']")).filter(el => {
        return el.querySelector("span[data-icon='send']");
    });
    if (allBtns.length > 0) {
        allBtns[allBtns.length - 1].click();
        return "Clicou no ultimo botao com icone send";
    }
    
    return "Nao encontrou botao de envio";
})()
"""
res = safari_dom.eval_script(url_contains="web.whatsapp.com", script=js)
print(res["result"]["data"])
