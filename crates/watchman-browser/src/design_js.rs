//! Embedded Watchman Browser Design & Agent Inspection Script
//! (1:1 port of `D:\Projects\watchman\src-tauri\src\browser\design.js`, configured with
//! `SHOW_BAR = false` for embedded Watchman Browser tabs where the native Rune toolbar drives it).

#![forbid(unsafe_code)]

/// Full `window.__watchmanDesign` script injected into every Chromium tab via
/// `Page.addScriptToEvaluateOnNewDocument` and `Runtime.evaluate`.
pub const DESIGN_SCRIPT: &str = r##"(function(){
"use strict";
if(window.top!==window||window.__watchmanDesign)return;
var picker=null,chromeHost=null,pending=null,refs=[],logged=[],dropped=0,changes=0,changeTimer=0,leaving=false;
var MAX={text:400,html:6000,selector:700,path:900,classes:20,attr:300,components:6};
var STYLES=["display","position","width","height","margin","padding","color","background-color","border","border-radius","font-family","font-size","font-weight","line-height","text-align","z-index"];
var ATTRIBUTES=["id","role","aria-label","name","type","href","src","alt","placeholder","title","for","data-testid"];
var SECRET_ATTR=/token|secret|passw|auth|session|csrf|api[-_]?key|credential/i;
var LOG_SECRET=/((?:token|secret|passw\w*|api[-_]?key|authorization|bearer|credential)\w*["']?\s*[:=]\s*["']?)[^\s"',;]+/gi;
var INTERACTIVE="a[href],button,input,select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=tab],[role=menuitem],[contenteditable=''],[contenteditable=true]";
var doc=document,efp=doc.elementFromPoint.bind(doc),computed=window.getComputedStyle.bind(window);
var cssEscape=window.CSS&&CSS.escape?CSS.escape.bind(CSS):function(s){return s;};
var stringify=JSON.stringify,round=Math.round,query=doc.querySelector.bind(doc),queryAll=doc.querySelectorAll.bind(doc);
var valueSetters={INPUT:Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,"value"),TEXTAREA:Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype,"value")};
function whole(v){var n=round(v);return Number.isFinite(n)?n:0;}
function clamp(v,m){var s=String(v==null?"":v);return s.length>m?s.slice(0,m)+"…":s;}
function squash(t){return String(t==null?"":t).replace(/\s+/g," ").trim();}
function withoutQuery(r){try{var u=new URL(r,location.href);return u.origin+u.pathname;}catch(e){return "";}}
function box(el){var r=el.getBoundingClientRect();return{x:whole(r.left),y:whole(r.top),width:whole(r.width),height:whole(r.height)};}
function isShown(el){var r=el.getBoundingClientRect();if(r.width<=0||r.height<=0)return false;var s=computed(el);return s.visibility!=="hidden"&&s.display!=="none";}
function describe(n){var t=n.tagName.toLowerCase();if(n.id)return t+"#"+n.id;var c=typeof n.className==="string"?n.className.trim().split(/\s+/)[0]:"";return c?t+"."+c:t;}
function selectorFor(el){
  if(el.id&&doc.querySelectorAll("#"+cssEscape(el.id)).length===1)return "#"+cssEscape(el.id);
  var parts=[],node=el;
  for(var d=0;node&&node.nodeType===1&&d<8;d++){
    var tag=node.tagName.toLowerCase();
    if(node.id&&doc.querySelectorAll("#"+cssEscape(node.id)).length===1){parts.unshift("#"+cssEscape(node.id));break;}
    if(tag==="html"||tag==="body"){parts.unshift(tag);break;}
    var idx=1;for(var sib=node.previousElementSibling;sib;sib=sib.previousElementSibling){if(sib.tagName===node.tagName)idx++;}
    parts.unshift(tag+":nth-of-type("+idx+")");node=node.parentElement;
  }
  return clamp(parts.join(" > "),MAX.selector);
}
function ancestorPath(el){var p=[];for(var n=el;n&&n.nodeType===1&&p.length<10;n=n.parentElement)p.unshift(describe(n));return clamp(p.join(" > "),MAX.path);}
function safeHtml(el){
  var copy=el.cloneNode(true);
  var drop=copy.querySelectorAll("script,noscript,template");for(var i=0;i<drop.length;i++)drop[i].remove();
  var all=[copy].concat(Array.prototype.slice.call(copy.querySelectorAll("*")));
  for(var j=0;j<all.length;j++){
    var node=all[j],names=[];
    for(var k=0;k<node.attributes.length;k++)names.push(node.attributes[k].name);
    for(var n=0;n<names.length;n++){
      var a=names[n],l=a.toLowerCase();
      if(l.indexOf("on")===0||SECRET_ATTR.test(a)||(l==="value"&&/^(input|textarea)$/i.test(node.tagName)))node.removeAttribute(a);
      else if(l==="href"||l==="src"||l==="action")node.setAttribute(a,withoutQuery(node.getAttribute(a)));
    }
  }
  return clamp(copy.outerHTML,MAX.html);
}
function attributes(el){var out=[];for(var i=0;i<ATTRIBUTES.length;i++){var n=ATTRIBUTES[i];if(!el.hasAttribute(n))continue;var v=el.getAttribute(n);if(n==="href"||n==="src")v=withoutQuery(v);out.push({name:n,value:clamp(v,MAX.attr)});}return out;}
function styles(el){var s=computed(el),out=[];for(var i=0;i<STYLES.length;i++){var v=s.getPropertyValue(STYLES[i]);if(v)out.push({name:STYLES[i],value:clamp(v,200)});}return out;}
function componentName(t){if(!t||typeof t==="string")return null;if(typeof t==="function")return t.displayName||t.name||null;if(typeof t==="object")return t.displayName||(t.render&&(t.render.displayName||t.render.name))||(t.type&&componentName(t.type))||null;return null;}
function reactInfo(el){var key=null;for(var name in el){if(name.indexOf("__reactFiber$")===0||name.indexOf("__reactInternalInstance$")===0){key=name;break;}}if(!key)return null;var comps=[],src=null,f=el[key];for(var s=0;f&&s<40&&comps.length<MAX.components;s++){var l=componentName(f.type);if(l&&comps.indexOf(l)===-1)comps.push(clamp(l,100));if(!src&&f._debugSource&&f._debugSource.fileName){var d=f._debugSource;src=clamp(d.fileName+":"+(d.lineNumber||0)+":"+(d.columnNumber||0),500);}f=f.return;}if(comps.length===0&&!src)return null;return{components:comps,source:src};}
function capture(el){
  var r=el.getBoundingClientRect();
  var cls=typeof el.className==="string"?el.className.trim().split(/\s+/).filter(Boolean):[];
  return{url:withoutQuery(location.href),title:clamp(doc.title,300),viewport:{width:whole(window.innerWidth),height:whole(window.innerHeight)},element:{tag:el.tagName.toLowerCase(),selector:selectorFor(el),path:ancestorPath(el),text:clamp(squash(el.innerText||el.textContent),MAX.text),html:safeHtml(el),classes:cls.slice(0,MAX.classes).map(function(c){return clamp(c,100);}),attributes:attributes(el),rect:{x:whole(r.left),y:whole(r.top),width:whole(r.width),height:whole(r.height)},styles:styles(el),react:reactInfo(el)}};
}
function nameOf(el){return clamp(squash(el.getAttribute("aria-label")||el.getAttribute("placeholder")||el.innerText||el.getAttribute("title")||el.getAttribute("alt")||""),100);}
function readPage(){
  refs=[];var elements=[],all=queryAll(INTERACTIVE);
  for(var i=0;i<all.length&&elements.length<300;i++){
    var el=all[i],r=el.getBoundingClientRect();
    if(r.width<=0||r.height<=0||el.disabled)continue;
    refs.push(el);
    var item={ref:refs.length,tag:el.tagName.toLowerCase(),name:nameOf(el),rect:box(el)};
    if(el.tagName==="INPUT")item.type=clamp(el.type,40);
    if(el.tagName==="A")item.href=withoutQuery(el.getAttribute("href"));
    elements.push(item);
  }
  return{url:withoutQuery(location.href),title:clamp(doc.title,300),text:clamp(doc.body?(doc.body.innerText||"").replace(/\n{3,}/g,"\n\n"):"",20000),elements:elements};
}
function locate(ref,selector){
  if(typeof ref==="number"){var held=refs[ref-1];return held&&held.isConnected?{el:held}:{error:"No such element; read the page again."};}
  if(typeof selector==="string"&&selector){try{var hit=query(selector);return hit?{el:hit}:{error:"No such element; nothing matches that selector."};}catch(e){return{error:"Invalid selector."};}}
  return{error:"Give a ref or CSS selector."};
}
function act(ref,selector,text){
  var found=locate(ref,selector);if(!found.el)return found.error||"No such element";
  var el=found.el;if(el.scrollIntoView)el.scrollIntoView({block:"center"});if(el.focus)el.focus();
  if(text==null){leaving=false;el.click();return "ok";}
  var setter=valueSetters[el.tagName];
  if(setter&&setter.set)setter.set.call(el,String(text));
  else if(el.isContentEditable)el.textContent=String(text);
  else return "That element takes no text.";
  el.dispatchEvent(new Event("input",{bubbles:true}));
  el.dispatchEvent(new Event("change",{bubbles:true}));
  return "ok";
}
function present(selector,text){
  if(typeof selector==="string"&&selector){try{var el=query(selector);return!!el&&isShown(el);}catch(e){return false;}}
  if(typeof text==="string"&&text&&doc.body){return squash(doc.body.innerText||doc.body.textContent).toLowerCase().indexOf(squash(text).toLowerCase())!==-1;}
  return false;
}
function record(level,text){var line=clamp(String(text).replace(LOG_SECRET,"$1[hidden]"),300);if(logged.length>=50){logged.shift();dropped++;}logged.push({level:level,text:line});}
["error","warn"].forEach(function(lv){var orig=window.console&&window.console[lv];if(typeof orig==="function"){window.console[lv]=function(){try{record(lv,Array.prototype.map.call(arguments,function(a){return typeof a==="string"?a:String(a);}).join(" "));}catch(e){}return orig.apply(this,arguments);};}});
window.addEventListener("error",function(ev){record("exception",String(ev.message||"Script error"));},true);
var BAR_CSS=":host{all:initial}.hidden{display:none}.overlay{position:fixed;inset:0;z-index:2147483646;cursor:crosshair}.box{position:fixed;pointer-events:none;z-index:2147483646;border:2px solid #d97757;background:rgba(217,119,87,.14);border-radius:2px}.label{position:fixed;pointer-events:none;z-index:2147483647;padding:2px 6px;border-radius:4px;background:#d97757;color:#fff;font:11px/1.4 ui-monospace,monospace;white-space:nowrap}";
function mount(){
  if(!doc.documentElement)return;
  var host=doc.createElement("watchman-browser-bar");chromeHost=host;
  var root=host.attachShadow({mode:"closed"});
  var st=doc.createElement("style");st.textContent=BAR_CSS;root.appendChild(st);
  var overlay=doc.createElement("div");overlay.className="overlay hidden";
  var boxEl=doc.createElement("div");boxEl.className="box hidden";
  var labelEl=doc.createElement("div");labelEl.className="label hidden";
  root.append(overlay,boxEl,labelEl);
  var picking=false,minimised=false,hovered=null;
  function under(x,y){overlay.style.pointerEvents="none";var el=efp(x,y);overlay.style.pointerEvents="";return el&&el!==host&&el.nodeType===1?el:null;}
  function outline(el){
    hovered=el;
    if(!el){boxEl.classList.add("hidden");labelEl.classList.add("hidden");return;}
    var r=el.getBoundingClientRect();
    boxEl.style.left=r.left+"px";boxEl.style.top=r.top+"px";boxEl.style.width=r.width+"px";boxEl.style.height=r.height+"px";boxEl.classList.remove("hidden");
    labelEl.textContent=describe(el)+"  "+Math.round(r.width)+"×"+Math.round(r.height);
    labelEl.style.left=Math.max(0,r.left)+"px";labelEl.style.top=(r.top>22?r.top-22:r.bottom+4)+"px";labelEl.classList.remove("hidden");
  }
  function onMove(ev){outline(under(ev.clientX,ev.clientY));}
  function onClick(ev){
    ev.preventDefault();ev.stopPropagation();
    var el=under(ev.clientX,ev.clientY)||hovered;stop();
    if(!el)return;var json=stringify(capture(el));if(typeof json==="string")pending=json;
  }
  function onKey(ev){if(ev.key==="Escape"){ev.preventDefault();ev.stopPropagation();stop();}}
  function start(){picking=true;minimised=false;overlay.classList.remove("hidden");overlay.addEventListener("mousemove",onMove);overlay.addEventListener("click",onClick,true);window.addEventListener("keydown",onKey,true);}
  function stop(){picking=false;overlay.classList.add("hidden");overlay.removeEventListener("mousemove",onMove);overlay.removeEventListener("click",onClick,true);window.removeEventListener("keydown",onKey,true);outline(null);}
  picker={pick:function(){picking?stop():start();},show:function(){minimised=false;},minimise:function(){stop();minimised=true;},state:function(){return(minimised?"minimised":"open")+(picking?" picking":"");}};
  doc.documentElement.appendChild(host);
}
Object.defineProperty(window,"__watchmanDesign",{value:Object.freeze({
  take:function(){var j=pending;pending=null;return j;},
  pick:function(){if(picker)picker.pick();},
  showPicker:function(){if(picker)picker.show();},
  minimisePicker:function(){if(picker)picker.minimise();},
  picker:function(){return picker?picker.state():null;},
  read:function(){return stringify(readPage());},
  inspect:function(r,s){var f=locate(r,s);return f.el?stringify(capture(f.el)):null;},
  click:function(r,s){return act(r,s,null);},
  type:function(r,s,t){return act(r,s,t);},
  consoleLog:function(){return stringify({entries:logged.slice(),dropped:dropped});},
  chrome:function(shown){if(!chromeHost)return "none";if(shown===false)chromeHost.style.setProperty("display","none","important");else chromeHost.style.removeProperty("display");return "ok";},
  changes:function(){return String(changes);},
  present:function(s,t){return present(s,t)?"yes":"no";},
  reload:function(){window.location.reload();return "ok";}
}),writable:false,configurable:false,enumerable:false});
if(doc.readyState==="loading")doc.addEventListener("DOMContentLoaded",mount,{once:true});else mount();
})();"##;

/// Compact interactive-only DOM annotation script assigning numeric `[1]`, `[2]` handles
/// to visible clickable/editable elements so agents never ingest bloated raw HTML dumps.
///
/// Topic: browser dom compaction
pub const ANNOTATED_DOM_JS: &str = r##"(function(){
  var q='a[href],button,input,select,textarea,[role="button"],[role="link"],[role="tab"],[contenteditable="true"]';
  var nodes=Array.prototype.slice.call(document.querySelectorAll(q));
  var items=[],idx=1;
  for(var i=0;i<nodes.length&&items.length<200;i++){
    var el=nodes[i],r=el.getBoundingClientRect();
    if(r.width<=0||r.height<=0)continue;
    var label=(el.getAttribute('aria-label')||el.innerText||el.value||el.placeholder||el.title||'').replace(/\s+/g,' ').trim().slice(0,80);
    items.push({
      id:idx++,
      tag:el.tagName.toLowerCase(),
      role:el.getAttribute('role')||'',
      label:label,
      href:(el.getAttribute('href')||'').slice(0,120)
    });
  }
  return JSON.stringify({url:location.href,title:document.title||'',items:items});
})();"##;

/// One interactive element extracted by [`ANNOTATED_DOM_JS`] with a compact numeric handle.
///
/// Topic: browser dom compaction
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct AnnotatedDomItem {
    pub id: usize,
    pub tag: String,
    #[serde(default)]
    pub role: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub href: String,
}

/// Compact interactive DOM snapshot returned by [`ANNOTATED_DOM_JS`].
///
/// Topic: browser dom compaction
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct AnnotatedDomSnapshot {
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub items: Vec<AnnotatedDomItem>,
}

/// Parses the JSON output produced by [`ANNOTATED_DOM_JS`].
///
/// Topic: browser dom compaction
pub fn parse_annotated_dom_json(raw: &str) -> Result<AnnotatedDomSnapshot, String> {
    serde_json::from_str::<AnnotatedDomSnapshot>(raw.trim())
        .map_err(|e| format!("invalid annotated DOM snapshot: {e}"))
}

/// Renders an [`AnnotatedDomSnapshot`] into concise `[id] tag "label"` lines for agent prompts.
///
/// Topic: browser dom compaction
pub fn format_annotated_dom_compact(snap: &AnnotatedDomSnapshot) -> String {
    let mut out = format!("Page: {} ({})\n", snap.title.trim(), snap.url.trim());
    for item in &snap.items {
        let role = if item.role.is_empty() {
            item.tag.as_str()
        } else {
            item.role.as_str()
        };
        let href_part = if item.href.is_empty() {
            String::new()
        } else {
            format!(" -> {}", item.href)
        };
        out.push_str(&format!("[{}] {} \"{}\"{}\n", item.id, role, item.label, href_part));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Verifies `ANNOTATED_DOM_JS`, compact formatting, and invalid JSON rejection in `design_js`.
    ///
    /// Topic: tests
    #[test]
    fn design_js_annotated_dom_parses_formats_and_rejects_bad_json() {
        assert!(ANNOTATED_DOM_JS.contains("getBoundingClientRect"));
        let raw = r#"{"url":"http://127.0.0.1:3000","title":"Dash","items":[{"id":1,"tag":"button","role":"","label":"Run","href":""}]}"#;
        let snap = parse_annotated_dom_json(raw).expect("parses valid snapshot");
        let compact = format_annotated_dom_compact(&snap);
        assert!(compact.contains("[1] button \"Run\""));
        assert!(parse_annotated_dom_json("not json").is_err());
    }
}
