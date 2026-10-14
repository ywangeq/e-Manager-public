import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import ts from "typescript";
import { createSentinelScalePreferences } from "../electron/sentinel-scale-preferences.mjs";
import { nextSentinelScale, normalizeSentinelScale, sentinelParticleCount, sentinelSizeForWorkArea } from "../shared/sentinel-scale.mjs";
import { windowBoundsForState, windowResizePolicyForState } from "../electron/window-position.mjs";

for (const invalid of [null, undefined, NaN, Infinity, "250", {}]) assert.equal(normalizeSentinelScale(invalid),100);
assert.equal(normalizeSentinelScale(500),250); assert.equal(normalizeSentinelScale(-10),60);
assert.equal(nextSentinelScale(250,"increase"),250); assert.equal(nextSentinelScale(60,"decrease"),60);
assert.equal(nextSentinelScale(200,"reset"),100); assert.equal(nextSentinelScale(200,"bad"),200);
assert.equal(sentinelParticleCount(100),5000); assert.equal(sentinelParticleCount(250),18034);
const workArea = { x:-1000, y:0, width:1000, height:800 };
assert.deepEqual(sentinelSizeForWorkArea(250,workArea),{width:625,height:645});
const narrow = sentinelSizeForWorkArea(250,{width:300,height:400});
assert.equal(narrow.width,300); assert(narrow.height<=400);
const directory = mkdtempSync(path.join(os.tmpdir(),"sentinel-scale-"));
try {
  const filePath = path.join(directory,"scale.json");
  const pref = createSentinelScalePreferences(filePath);
  assert.equal(pref.read(),100); pref.remember(245); pref.flush();
  assert.equal(createSentinelScalePreferences(filePath).read(),245,"relaunch restores zoom");
  assert.deepEqual(JSON.parse(readFileSync(filePath)),{version:1,percent:245},"presentation-only persistence");
  for(const bytes of ["bad",JSON.stringify({version:2,percent:200}),JSON.stringify({version:1,percent:"200"})]) {
    writeFileSync(filePath,bytes); assert.equal(createSentinelScalePreferences(filePath).read(),100);
  }
  let bounds = {x:-275,y:530,width:250,height:258};
  const sent = [];
  const context = vm.createContext({GROUP_STUDIO:true,expanded:false,sentinelScale:100,activeWindowDrag:null,
    COLLAPSED_SIZE:{width:250,height:258},EXPANDED_MIN_SIZE:{width:1100,height:720},
    collapsedWindowPosition:{x:bounds.x,y:bounds.y},sentinelScalePreferences:pref,
    nextSentinelScale,sentinelSizeForWorkArea,windowBoundsForState,windowResizePolicyForState,
    expandedSizeForWorkArea:()=>({width:1100,height:720}),
    screen:{getDisplayMatching:()=>({workArea}),getDisplayNearestPoint:()=>({workArea}),getPrimaryDisplay:()=>({workArea})},
    mainWindow:{isDestroyed:()=>false,getBounds:()=>bounds,setResizable(){},setMinimumSize(){},setMaximumSize(){},
      setBounds:next=>{bounds=next;},webContents:{send:(...args)=>sent.push(args)}}});
  const source = readFileSync(new URL("../electron/main.mjs",import.meta.url),"utf8");
  const ast = ts.createSourceFile("main.mjs",source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
  for(const name of ["collapsedSizeForWorkArea","adjustSentinelScale","applyWindowResizePolicy","anchorWindow"]) {
    const fn=ast.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text===name);assert(fn);vm.runInContext(fn.getText(ast),context);
  }
  for(let i=0;i<30;i++)vm.runInContext('adjustSentinelScale("increase")',context);
  assert.equal(context.sentinelScale,250);assert.equal(bounds.width,625);assert.equal(bounds.height,645);
  assert(bounds.x>=workArea.x && bounds.x+bounds.width<=workArea.x+workArea.width);
  assert(bounds.y>=workArea.y && bounds.y+bounds.height<=800,"edge clamping");
  context.expanded=true;vm.runInContext('adjustSentinelScale("decrease")',context);assert.equal(context.sentinelScale,250);
  context.expanded=false;context.activeWindowDrag={};vm.runInContext('adjustSentinelScale("reset")',context);assert.equal(context.sentinelScale,250);
  context.activeWindowDrag=null;vm.runInContext('adjustSentinelScale("reset")',context);assert.equal(bounds.width,250);
  assert(sent.every(([channel,state])=>channel==="desktop:window-state"&&state.expanded===false));
  // Execute the actual drag handler while enforcing Electron's size limits.
  const smallDisplay = {x:0,y:0,width:300,height:400};
  let minimum = [625,645], maximum = [625,645];
  context.sentinelScale=250;context.activeWindowDrag={windowX:-700,windowY:100,pointerX:-600,pointerY:200};
  context.EXPANDED_SIZE={width:1100,height:720};context.assertMainSender=()=>{};
  context.isFinitePoint=point=>Number.isFinite(point.x)&&Number.isFinite(point.y);
  context.screen.getDisplayNearestPoint=()=>({workArea:smallDisplay});
  context.mainWindow.setMinimumSize=(...size)=>{minimum=size;};
  context.mainWindow.setMaximumSize=(...size)=>{maximum=size;};
  context.mainWindow.setBounds=next=>{bounds={...next,width:Math.max(minimum[0],Math.min(maximum[0],next.width)),height:Math.max(minimum[1],Math.min(maximum[1],next.height))};};
  let dragCallback;
  function visit(node) {
    if(ts.isCallExpression(node)&&node.expression.getText(ast)==="ipcMain.on"&&node.arguments[0]?.text==="desktop:move-window-drag") dragCallback=node.arguments[1].getText(ast);
    ts.forEachChild(node,visit);
  }
  visit(ast);assert(dragCallback);
  vm.runInContext(`(${dragCallback})`,context)({}, {x:150,y:200});
  assert.equal(bounds.width,300);assert(bounds.height<=400);
  assert(bounds.x>=0&&bounds.x+bounds.width<=300&&bounds.y>=0&&bounds.y+bounds.height<=400,"drag updates size policy for target monitor");
} finally {rmSync(directory,{recursive:true,force:true});}
console.log("Sentinel zoom bounds, main-owned restart preferences and expanded/drag guards passed");
