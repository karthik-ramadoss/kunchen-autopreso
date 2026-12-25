// Browser-local view projection from the server's bounded typed request.
// No arbitrary appState, element update or file operation is accepted here.
const equalIds=(a,b)=>a.length===b.length&&a.every((id,i)=>id===b[i]);
const sortedIds=value=>Object.keys(value??{}).filter(id=>value[id]===true).sort();
const near=(a,b)=>Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a-b)<0.01;
const has=(o,k)=>Object.hasOwn(o,k);
export function viewSnapshot(appState){
  return {ids:sortedIds(appState.selectedElementIds),scrollX:appState.scrollX,scrollY:appState.scrollY,
    zoom:appState.zoom?.value,theme:appState.theme,background:appState.viewBackgroundColor,grid:appState.gridModeEnabled,
    width:appState.width,height:appState.height,viewOnly:appState.viewModeEnabled};
}
export function prepareNativeView(api,operation,{getCommonBounds,zoomToFitBounds,CaptureUpdateAction}){
  const native=api.getSceneElements().filter(e=>!e.isDeleted);
  if(operation.type==="set_view"){
    const patch={};
    if(has(operation,"ids")){
      if(operation.ids.some(id=>!native.some(e=>e.id===id&&!e.containerId)))throw new Error("View target missing.");
      patch.selectedElementIds=Object.fromEntries(operation.ids.map(id=>[id,true]));patch.selectedGroupIds={};
    }
    if(has(operation,"scrollX"))patch.scrollX=operation.scrollX;
    if(has(operation,"scrollY"))patch.scrollY=operation.scrollY;
    if(has(operation,"zoom"))patch.zoom={value:operation.zoom};
    if(has(operation,"theme"))patch.theme=operation.theme;
    if(has(operation,"background"))patch.viewBackgroundColor=operation.background;
    if(has(operation,"grid"))patch.gridModeEnabled=operation.grid;
    return {
      run:()=>api.updateScene({appState:patch,captureUpdate:CaptureUpdateAction.NEVER}),
      check:s=>s.viewOnly===true&&(!has(operation,"ids")||equalIds(s.ids,[...operation.ids].sort()))&&
        (!has(operation,"scrollX")||near(s.scrollX,operation.scrollX))&&(!has(operation,"scrollY")||near(s.scrollY,operation.scrollY))&&
        (!has(operation,"zoom")||near(s.zoom,operation.zoom))&&(!has(operation,"theme")||s.theme===operation.theme)&&
        (!has(operation,"background")||s.background===operation.background)&&(!has(operation,"grid")||s.grid===operation.grid),
    };
  }
  if(operation.type==="fit_view"){
    const ids=operation.ids??native.filter(e=>!e.containerId).map(e=>e.id);
    const targets=native.filter(e=>ids.includes(e.id)||ids.includes(e.containerId));
    if(!ids.length||ids.some(id=>!targets.some(e=>e.id===id&&!e.containerId)))throw new Error("View fit target missing.");
    const bounds=getCommonBounds(targets),options={fitToViewport:true,viewportZoomFactor:0.8,minZoom:0.1,maxZoom:3};
    const expected=zoomToFitBounds({bounds,appState:api.getAppState(),...options}).appState;
    return {
      run:()=>api.scrollToContent(targets,{...options,animate:false}),
      check:s=>s.viewOnly===true&&near(s.scrollX,expected.scrollX)&&near(s.scrollY,expected.scrollY)&&near(s.zoom,expected.zoom.value)&&
        (bounds[0]+s.scrollX)*s.zoom>=-1&&(bounds[1]+s.scrollY)*s.zoom>=-1&&
        (bounds[2]+s.scrollX)*s.zoom<=s.width+1&&(bounds[3]+s.scrollY)*s.zoom<=s.height+1,
      fitIds:ids,bounds,
    };
  }
  throw new Error("Unsupported view request.");
}
