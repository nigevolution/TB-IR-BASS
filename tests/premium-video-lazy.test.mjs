import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

for (const page of ['index.html','en/index.html','es/index.html','pt-pt/index.html']) {
  const html=fs.readFileSync(new URL('../public/'+page, import.meta.url),'utf8');
  test(page+' delays both premium MP4s until play and keeps the selected audio', () => {
    const tags = [...html.matchAll(/<video\b[^>]*\bid="(tbFeedbackVideo|tbSalesVideo)"[^>]*>/g)];
    assert.equal(tags.length,2);
    assert.match(html, /#tbFeedbackVideoFrame\s*\{[^}]*background-image:\s*url\(['"]?\/videos\/premium\/feedbacks-reais-poster\.jpg/);
    assert.match(html, /#tbSalesVideoFrame\s*\{[^}]*background-image:\s*url\(['"]?\/videos\/premium\/criativo-1-poster\.jpg/);
    assert.match(html, /\.tb-sales-video-frame:not\(\.has-media\)\s+\.tb-sales-video-player\s*\{[^}]*opacity:\s*0/);
    const videos={}, els={}, buttons={};
    const makeEl=(attrs={})=>({attrs:{...attrs},events:{},paused:true,currentTime:0,duration:35,textTracks:[],classList:{values:new Set(),toggle(){},add(k){this.values.add(k)},contains(k){return this.values.has(k)}},getAttribute(k){return this.attrs[k]??null},setAttribute(k,v){this.attrs[k]=v},addEventListener(k,fn){(this.events[k]??=[]).push(fn)},fire(k){for(const fn of this.events[k]??[])fn()},pause(){this.paused=true},play(){assert.ok(this.attrs.src,'play requires source');this.paused=false;return Promise.resolve()},load(){this.loads=(this.loads??0)+1}});
    for(const [,id] of tags){
      const tag=tags.find(t=>t[1]===id)[0];
      assert.doesNotMatch(tag,/\ssrc=/,'no live MP4 source before click');
      assert.match(tag,/\spreload="none"/);
      assert.doesNotMatch(tag,/\scontrols(?:\s|>)/,'native controls hidden until explicit play');
      const src=tag.match(/\sdata-src="([^"]+)"/)?.[1];
      assert.ok(src?.endsWith('.mp4'));
      videos[id]=els[id]=makeEl({'data-src':src}); els[id+'Frame']=makeEl(); els[id+'Play']=makeEl();
    }
    for(const attr of ['data-fb-audio','data-demo-audio','data-fb-cc','data-demo-cc']){
      buttons[attr]=[...html.matchAll(new RegExp('<button[^>]*'+attr+'="([^"]+)"[^>]*>','g'))].map(([tag,lang])=>makeEl({[attr]:lang,'data-src':tag.match(/\sdata-src="([^"]+)"/)?.[1]}));
    }
    const script=[...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].find(m=>m[1].includes("const players = [['tbFeedbackVideo'"))?.[1];
    assert.ok(script);
    vm.runInNewContext(script,{document:{getElementById:id=>els[id]??null,querySelectorAll:q=>buttons[q.slice(1,-1)]??[]}});
    for(const [id,attr] of [['tbFeedbackVideo','data-fb-audio'],['tbSalesVideo','data-demo-audio']]){
      const v=videos[id];
      assert.equal(v.getAttribute('src'),null);
      const other=buttons[attr].find(b=>b.getAttribute('data-src') && b.getAttribute('data-src')!==v.getAttribute('data-src'));
      if(other){other.fire('click');assert.equal(v.getAttribute('src'),null);assert.equal(v.loads??0,0);assert.equal(v.getAttribute('data-src'),other.getAttribute('data-src'));}
      els[id+'Play'].fire('click');
      assert.equal(v.getAttribute('src'),v.getAttribute('data-src'));
      assert.equal(v.paused,false);
      assert.equal(v.controls,true);
      assert.equal(els[id+'Frame'].classList.contains('has-media'),false);
      v.fire('playing');
      assert.equal(els[id+'Frame'].classList.contains('has-media'),true);
    }
  });
}
