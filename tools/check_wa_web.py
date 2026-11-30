import sys
sys.path.insert(0, "/Users/elbsferreiranobre/Library/Application Support/com.nigevolution.computer-use-agent")
import safari_dom

js = """
(() => {
    const main = document.querySelector("#main");
    if (!main) return "Sem #main";
    const header = main.querySelector("header");
    const footer = main.querySelector("footer");
    const input = footer ? footer.querySelector("[contenteditable='true']") : null;
    return {
        contact: header ? header.innerText.split("\\n")[0] : null,
        hasInput: !!input,
        inputText: input ? input.innerText : null
    };
})()
"""
res = safari_dom.eval_script(url_contains="web.whatsapp.com", script=js)
print(res["result"]["data"])
