/* Shared relative navigation. Angles are internal geometry, never player instructions. */
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.CourierNavigation=api;})(typeof window!=='undefined'?window:globalThis,function(){
 'use strict';
 const wrap=n=>((n+540)%360+360)%360-180;
 function direction(target,current){const d=wrap(target-current),a=Math.abs(d);if(a<=32)return {kind:'forward',label:'Вперёд',command:'Пройди вперёд по улице.',icon:'↑'};if(a>=140)return {kind:'back',label:'Назад',command:'Обернись назад.',icon:'↶'};if(d>0)return a<70?{kind:'slight-right',label:'Чуть правее',command:'Немного поверни направо.',icon:'↗'}:{kind:'right',label:'Направо',command:'Поверни направо.',icon:'→'};return a<70?{kind:'slight-left',label:'Чуть левее',command:'Немного поверни налево.',icon:'↖'}:{kind:'left',label:'Налево',command:'Поверни налево.',icon:'←'};}
 function nearest(neighbors,yaw,max=55){return neighbors.map(n=>({node:n,gap:Math.abs(wrap(n.yaw-yaw))})).filter(n=>n.gap<=max).sort((a,b)=>a.gap-b.gap)[0]?.node||null;}
 return {wrap,direction,nearest};
});
