const EDGE_CURVES = { handoff: 4, assist: -5, context: 5, parallel: -4 };
const GROUP_NODE_WIDTH = 126;
const GROUP_NODE_HEIGHT = 105;
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

export function assignGroupMemberCanvasPositions(members = [], manualPositions = {}, { canvasWidth = 1000, canvasHeight = 600 } = {}) {
  const positions = {};
  const occupied = [];
  const safeWidth = Math.max(1, canvasWidth);
  const safeHeight = Math.max(1, canvasHeight);
  const isPoint = (point) => Number.isFinite(point?.x) && Number.isFinite(point?.y);
  const collides = (point) => occupied.some((other) => {
    // Canvas coordinates and node dimensions share the same zoom transform,
    // so collision testing in the unscaled coordinate system is exact.
    const horizontalGap = Math.abs(point.x - other.x) * safeWidth / 100;
    const verticalGap = Math.abs(point.y - other.y) * safeHeight / 100;
    return horizontalGap < GROUP_NODE_WIDTH && verticalGap < GROUP_NODE_HEIGHT;
  });

  // Preserve free dragged positions, then place remaining members into the
  // nearest unoccupied natural slot.
  for (const member of members) {
    const point = manualPositions[member.id];
    if (!isPoint(point) || collides(point)) continue;
    positions[member.id] = point;
    occupied.push(point);
  }

  const unplaced = members.filter((member) => !positions[member.id]);
  const columns=Math.min(members.length,Math.floor(safeWidth/(GROUP_NODE_WIDTH+20)));
  const rows=Math.min(Math.ceil(members.length/Math.max(1,columns)),Math.floor(safeHeight/(GROUP_NODE_HEIGHT+20)));
  const visibleSlots=Array.from({length:columns*rows},(_,index)=>({x:(index%columns+.5)*100/columns,y:(Math.floor(index/columns)+.5)*100/rows}));
  const canvasArea = safeWidth * safeHeight;
  const spacing = Math.sqrt((GROUP_NODE_WIDTH * GROUP_NODE_HEIGHT * 2.5) / canvasArea) * 100;
  let candidateIndex = 0;
  for (const member of unplaced) {
    let point = null;
    const preferred={x:50+Math.cos(candidateIndex*GOLDEN_ANGLE)*spacing*safeHeight/safeWidth,y:50+Math.sin(candidateIndex*GOLDEN_ANGLE)*spacing};
    point=visibleSlots.filter(candidate=>!collides(candidate)).sort((a,b)=>Math.hypot(a.x-preferred.x,a.y-preferred.y)-Math.hypot(b.x-preferred.x,b.y-preferred.y))[0]||null;
    if(point)candidateIndex+=1;
    while (!point) {
      const radius = spacing * Math.sqrt(candidateIndex + 1);
      const angle = candidateIndex * GOLDEN_ANGLE;
      candidateIndex += 1;
      const candidate = {
        x: 50 + Math.cos(angle) * radius * safeHeight / safeWidth,
        y: 50 + Math.sin(angle) * radius,
      };
      if (!collides(candidate)) { point = candidate; break; }
    }
    positions[member.id] = point;
    occupied.push(point);
  }
  return positions;
}

export function groupMemberCanvasPositionsOverlap(first, second, { canvasWidth = 1000, canvasHeight = 600 } = {}) {
  if (![first?.x, first?.y, second?.x, second?.y].every(Number.isFinite)) return false;
  return Math.abs(first.x - second.x) * Math.max(1, canvasWidth) / 100 < GROUP_NODE_WIDTH &&
    Math.abs(first.y - second.y) * Math.max(1, canvasHeight) / 100 < GROUP_NODE_HEIGHT;
}

export function createGroupPreviewEdgeGeometry(edge, positions, { curveOffset = 0 } = {}) {
  const from = positions[edge.from];
  const to = positions[edge.to];
  if (!Number.isFinite(from?.x) || !Number.isFinite(from?.y) || !Number.isFinite(to?.x) || !Number.isFinite(to?.y)) return null;
  const deltaX = to.x - from.x;
  const deltaY = to.y - from.y;
  const distance = Math.hypot(deltaX, deltaY) || 1;
  let curve = (EDGE_CURVES[edge.type] || 0) + curveOffset;
  // If another node sits in the direct corridor, bend away from it so links do not cover avatars.
  for (const [id, point] of Object.entries(positions)) {
    if (id === edge.from || id === edge.to || !Number.isFinite(point?.x) || !Number.isFinite(point?.y)) continue;
    const projection = ((point.x - from.x) * deltaX + (point.y - from.y) * deltaY) / (distance * distance);
    if (projection <= .12 || projection >= .88) continue;
    const cross = deltaX * (point.y - from.y) - deltaY * (point.x - from.x);
    const corridor = Math.abs(cross) / distance;
    if (corridor < 13) curve += (cross >= 0 ? -1 : 1) * (14 - corridor);
  }
  const curveLimit=Math.max(22,Math.abs(curveOffset)+5);
  curve = Math.max(-curveLimit, Math.min(curveLimit, curve));
  const controlX = (from.x + to.x) / 2 + (-deltaY / distance) * curve;
  const controlY = (from.y + to.y) / 2 + (deltaX / distance) * curve;
  return { ...edge, d: `M ${from.x} ${from.y} Q ${controlX} ${controlY} ${to.x} ${to.y}`, controlX, controlY, labelX: (from.x + 2 * controlX + to.x) / 4, labelY: (from.y + 2 * controlY + to.y) / 4 };
}

// Layout only: preserve every projected dependency and move its visual lane/label.
export function layoutGroupPreviewEdges(edges, positions, { canvasWidth = 1000, canvasHeight = 600, zoom = 1 } = {}) {
  const width=Math.max(1,canvasWidth),height=Math.max(1,canvasHeight),pairs=new Map();
  for(const edge of edges){const key=[edge.from,edge.to].sort().join(":");if(!pairs.has(key))pairs.set(key,[]);pairs.get(key).push(edge);}
  const occupied=Object.values(positions).map(point=>({x:point.x*width/100,y:point.y*height/100,w:GROUP_NODE_WIDTH*zoom,h:GROUP_NODE_HEIGHT*zoom}));
  const overlap=(a,b)=>Math.max(0,(a.w+b.w)/2+6-Math.abs(a.x-b.x))*Math.max(0,(a.h+b.h)/2+6-Math.abs(a.y-b.y));
  return edges.map(edge=>{
    const siblings=pairs.get([edge.from,edge.to].sort().join(":")),lane=siblings.indexOf(edge)-(siblings.length-1)/2;
    const curveOffset=siblings.length>1 ? lane*68*zoom/height*100*(edge.from<edge.to?1:-1)-(EDGE_CURVES[edge.type]||0) : 0;
    const geometry=createGroupPreviewEdgeGeometry(edge,positions,{curveOffset});
    if(!geometry||!edge.label)return geometry;
    const from=positions[edge.from],to=positions[edge.to],dx=(to.x-from.x)*width/100,dy=(to.y-from.y)*height/100,length=Math.hypot(dx,dy)||1;
    const boxWidth=(Math.max(edge.label.length,(edge.detail||"").length)*10+16)*zoom,boxHeight=(edge.detail?40:26)*zoom;
    let best=null;
    for(const t of [.5,.32,.68,.2,.8]){
      const x=((1-t)**2*from.x+2*(1-t)*t*geometry.controlX+t*t*to.x)*width/100;
      const y=((1-t)**2*from.y+2*(1-t)*t*geometry.controlY+t*t*to.y)*height/100;
      for(const offset of [0,1,-1,2,-2,3,-3,4,-4]){
        const candidate={x:Math.max(boxWidth/2+8,Math.min(width-boxWidth/2-8,x-dy/length*offset*28*zoom)),y:Math.max(boxHeight/2+8,Math.min(height-boxHeight/2-8,y+dx/length*offset*28*zoom)),w:boxWidth,h:boxHeight};
        const penalty=occupied.reduce((sum,other)=>sum+overlap(candidate,other),0);
        if(!best||penalty<best.penalty)best={...candidate,penalty};
        if(!penalty)break;
      }
      if(!best.penalty)break;
    }
    occupied.push(best);
    return {...geometry,labelX:best.x/width*100,labelY:best.y/height*100};
  }).filter(Boolean);
}
