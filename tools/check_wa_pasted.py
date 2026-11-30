import sys
sys.path.insert(0, "/Users/elbsferreiranobre/Library/Application Support/com.nigevolution.computer-use-agent")
import safari_dom

js = """
(() => {
    return {
        title: document.title,
        text: document.body.innerText.slice(0, 1000),
        hasSend: !!document.querySelector("span[data-icon='send'], button[aria-label='Enviar']")
    };
})()
"""
res = safari_dom.eval_script(url_contains="web.whatsapp.com", script=js)
print(res["result"]["data"])
