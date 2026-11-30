import sys
sys.path.insert(0, "/Users/elbsferreiranobre/Library/Application Support/com.nigevolution.computer-use-agent")
import safari_dom

js = """
(() => {
    const fileInputs = Array.from(document.querySelectorAll("input[type='file']")).map(i => ({
        accept: i.accept,
        name: i.name,
        multiple: i.multiple
    }));
    return {
        fileInputs: fileInputs,
        attachBtn: !!document.querySelector("span[data-icon='plus'], span[data-icon='attach-menu-plus'], span[data-icon='clip']")
    };
})()
"""
res = safari_dom.eval_script(url_contains="web.whatsapp.com", script=js)
print(res["result"]["data"])
