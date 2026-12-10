import sharp from 'sharp';
import type { PartBounds, RigManifest, RigPartRole } from '../../shared/contracts.js';
import { DEMO_PROJECT_ID } from '../../shared/defaults.js';
import { alphaCompositeOver, blank, computeTightBounds, cropRgba, encodePng, type RgbaImage } from '../compiler/imageOps.js';
import { clippedImage, partMetadata, restVisible, rigLandmarks } from '../compiler/rigCompiler.js';
import { atomicWrite, projectPath, projectUrl, saveProject, saveRig } from './projectStore.js';

const size=1024, ink='#272140';
const path=(d:string,fill:string,stroke='none',w=3)=>`<path d="${d}" fill="${fill}" stroke="${stroke}" stroke-width="${w}" stroke-linejoin="round" stroke-linecap="round"/>`;
const line=(d:string,color:string,w=3)=>path(d,'none',color,w);
const oval=(x:number,y:number,rx:number,ry:number,fill:string)=>`<ellipse cx="${x}" cy="${y}" rx="${rx}" ry="${ry}" fill="${fill}"/>`;
const mirror=(art:string)=>'<g transform="translate(1024 0) scale(-1 1)">'+art+'</g>';
const bilateral=(art:string)=>art+mirror(art);
function gradient(id:string,stops:string[],radial=false) {
  const tag=radial?'radialGradient':'linearGradient';
  const attrs=radial?'cx="50%" cy="55%" r="55%"':'x1="0" y1="0" x2=".18" y2="1"';
  return '<'+tag+' id="'+id+'" '+attrs+'>'+stops.map((c,i)=>'<stop offset="'+i/(stops.length-1)+'" stop-color="'+c+'"/>').join('')+'</'+tag+'>';
}
const defs='<defs>'+gradient('hair',['#262645','#494077','#8466ad','#b68cc9'])+
  gradient('silk',['#786ca9','#4f437b','#343254','#9985c8'])+gradient('skin',['#ffd7ca','#fff2df','#f8d6c6'])+
  gradient('jacket',['#454965','#30334c','#20253c'])+gradient('lining',['#e4e9f1','#b1bad2','#8794b6'])+
  gradient('iris',['#302438','#945534','#f3a44f','#ffe689'])+gradient('metal',['#fff2bb','#c69a5a','#ffefb0'])+
  '<radialGradient id="blush"><stop stop-color="#ee939a" stop-opacity=".6"/><stop offset="1" stop-color="#f4a8aa" stop-opacity="0"/></radialGradient></defs>';
const hair='url(#hair)',silk='url(#silk)',skin='url(#skin)',jacket='url(#jacket)',lining='url(#lining)',mint='#83f0e0',gold='url(#metal)';
function artwork() {
  const art=new Map<RigPartRole,string>();
  function pair(left:RigPartRole,right:RigPartRole,svg:string) {art.set(right,svg);art.set(left,mirror(svg));}
  const tail=path('M490 156 C364 99 286 238 300 394 C316 532 270 581 244 672 Q220 757 273 827 Q252 775 271 747 Q269 873 353 916 Q322 877 333 847 Q361 899 418 909 C375 822 454 788 467 675 Q507 479 526 299Z',hair,ink,5)
    +path('M332 375 Q360 482 295 664 Q259 771 312 836 Q283 758 340 659 Q393 554 366 395Z','#9c80b5')
    +line('M345 427 Q354 537 299 672 Q273 741 289 785','#dcc0e1',3)
    +line('M375 544 C379 661 291 762 350 852','#51456f',4);
  art.set('back_hair',bilateral(tail));
  const arm=path('M374 640 Q318 625 287 699 L215 944 Q206 970 230 981 L280 994 Q298 989 305 966 L378 770Z',jacket,ink,5)
    +path('M298 699 Q320 656 347 658 L317 763 L268 774Z',lining,ink,3)
    +path('M269 792 L311 777 L304 801 L261 816Z',mint)
    +line('M242 913 L279 798','#626583',4)+path('M219 934 L290 951 L280 987 L210 967Z','#42445b',ink,4)
    +line('M221 952 L277 968','#aca4c5',3);
  pair('arm_L','arm_R',arm);
  art.set('body_inner',path('M445 431 Q467 512 455 574 Q449 606 390 623 Q332 640 317 677 L348 1012 L677 1012 L707 677 Q690 638 634 623 Q575 604 569 574 Q557 509 579 431Z',skin,'#785360',4)
    +bilateral(line('M399 634 Q453 628 493 654','#dbab9e',3)));
  art.set('neck_shadow',path('M423 460 L590 457 L578 523 Q549 564 509 580 Q465 561 438 532Z','#d29b9e'));
  art.set('topwear_base',path('M367 622 L437 594 Q477 636 512 645 Q553 631 586 594 L657 622 Q695 641 704 680 L654 773 L676 1009 Q513 1037 348 1009 L370 773 L321 680 Q329 642 367 622Z',jacket,ink,5)
    +bilateral(path('M338 644 L431 597 L493 663 L459 811 L417 732 L393 767 L324 677Z',lining,ink,4)
      +path('M374 638 L422 611 L479 668 L462 701Z','#eff5f3')
      +path('M327 671 L384 734 L401 721 L414 735 L390 757Z',mint)
      +line('M352 804 L383 841 L375 934','#626683',4)
      +path('M366 938 L446 950 L442 971 L362 959Z','#484e68',ink,2))
    +path('M453 587 L510 610 L573 587 L566 616 L512 638 L458 614Z','#302d47',ink,3)
    +path('M512 607 L524 619 L512 633 L500 619Z',gold,ink,2)
    +line('M512 649 L512 1014','#9398b0',6)+line('M516 663 L516 1012','#42445b',2)
    +path('M502 665 L522 665 L519 690 L506 690Z',gold,ink,2)
    +path('M571 755 L623 740 L620 756 L569 771Z','#73798f',ink,2)
    +line('M578 758 L602 751',mint,3));
  const ear=path('M359 384 Q320 354 324 404 Q327 446 360 453 L381 411Z',skin,'#9a6674',4)+line('M333 392 Q342 386 352 417 Q340 412 338 425','#d39a9d',3);
  pair('ear_L','ear_R',ear);
  art.set('face_base',path('M512 191 C393 187 337 269 350 377 C354 454 392 503 472 544 Q501 564 512 564 Q523 564 552 544 C632 503 670 454 674 377 C687 269 631 187 512 191Z',skin,'#6a485b',4)
    +bilateral(oval(409,439,46,21,'url(#blush)')+line('M389 438 l-3 5 m13 -6 l-4 6 m14 -6 l-4 5','#e7a2a5',1.5)));
  art.set('nose',path('M510 422 Q507 437 505 444 Q509 449 518 444','#e8b3ad')+line('M515 431 l2 5','#fff9e9',3));
  const eye='M377 389 Q398 362 431 365 Q455 365 475 387 Q467 409 435 413 Q398 419 377 389Z';
  pair('eye_L_sclera','eye_R_sclera',path(eye,'#fff6ee','#805c71',2));
  pair('eye_L_iris','eye_R_iris',oval(430,387,23,28,ink)+oval(430,388,20.5,25,'url(#iris)')+oval(430,384,9,15,'#503247')+line('M415 397 Q422 410 437 405','#ffe198',3));
  pair('eye_L_highlight','eye_R_highlight',oval(420,374,7,5.5,'#fffdf2')+oval(440,394,3.6,3.8,'#fff6d7')+path('M435 401 l2 -4 2 4 -2 3Z','#fff3b6'));
  pair('eye_L_lashes_lower','eye_R_lashes_lower',line('M380 397 Q391 410 409 412 M446 410 Q458 408 465 403','#674354',3)+line('M392 406 l-4 4','#734a59',2));
  pair('eye_L_lashes_upper','eye_R_lashes_upper',path('M475 388 Q447 358 415 369 Q391 373 378 394 Q363 389 358 376 Q367 383 375 382 L365 366 L382 378 Q401 359 429 359 Q459 359 475 388Z',ink)+line('M388 363 Q419 346 447 356','#b97e89',2));
  pair('eye_L_closed','eye_R_closed',path('M375 399 Q413 352 474 397 Q425 367 381 404 L362 389Z',ink));
  const mouth='M478 484 Q512 490 546 484 Q539 515 514 516 Q490 515 478 484Z';
  art.set('mouth_cavity',path(mouth,'#673448'));
  art.set('mouth_tongue',oval(513,512,27,12,'#f18795'));
  art.set('mouth_teeth',path('M479 481 L545 481 L538 494 Q513 498 486 492Z','#fff9eb'));
  art.set('mouth_open',line('M479 485 Q506 491 546 484 Q541 504 530 511','#a85f70',2.8));
  art.set('mouth_closed',line('M483 483 Q495 491 509 488 Q526 490 541 481','#a25e6b',3.6)+line('M503 497 Q514 500 522 496','#ffeedd',3));
  pair('brow_L','brow_R',path('M382 341 Q414 316 459 339 Q420 330 387 346Z','#59415f'));
  const sidelock=path('M383 213 Q335 279 344 370 Q351 432 387 489 Q406 535 397 578 Q447 523 408 445 Q381 385 389 335 Q403 258 421 232Z',silk,ink,4)
    +path('M366 310 Q352 384 396 458 Q424 516 405 552 Q416 504 388 459 Q350 399 356 354Z','#b09acc')+line('M374 397 Q382 423 394 443','#d9c5df',2.5);
  pair('hair_side_L','hair_side_R',sidelock);
  art.set('hair_bangs_center',path('M340 367 C302 277 333 176 418 137 Q496 99 574 131 C672 155 712 253 679 367 Q652 344 636 278 Q632 310 644 338 Q593 321 567 256 Q573 296 550 332 Q538 303 521 283 Q519 321 476 351 Q488 324 477 297 Q444 336 402 347 Q423 321 426 299 Q380 341 348 352Z',hair,ink,5)
    +path('M347 280 Q353 190 440 153 Q513 123 567 151 Q442 132 367 250Z','#9381ae')
    +path('M368 241 Q398 184 448 166 Q410 186 390 216 L397 212 L381 237Z','#cebad8')
    +path('M526 147 Q585 142 636 211 L617 197 Q580 161 540 158Z','#ae9bbf')
    +line('M466 172 Q462 259 406 319 M505 178 Q511 246 484 290 M556 177 Q552 211 567 254 M604 194 Q640 237 638 278','#494366',3));
  art.set('ahoge',path('M493 140 Q474 85 411 89 Q447 52 492 89 Q515 106 516 137Z',hair,ink,4)+line('M432 84 Q478 77 498 118','#c4a5d2',3));
  art.set('headwear',bilateral(path('M344 250 Q315 215 310 122 Q359 135 397 171 L382 189 L340 156 L354 215 L367 222Z','#37374f',ink,5)
    +path('M337 193 L323 142 Q355 155 380 176 L374 182 L337 160 L346 197Z',mint)
    +path('M337 233 L363 208 L378 219 L352 251Z',lining,ink,3)
    +line('M348 233 L363 220',mint,4))+path('M613 253 L649 225 L655 230 L619 260Z',gold,ink,2)
    +path('M624 260 L656 237 L660 243 L630 266Z',mint,ink,2));
  return art;
}
export async function generateDemoRig() {
  const id=DEMO_PROJECT_ID,name='Lumina · 示範角色';
  const layers:{role:RigPartRole;bounds:PartBounds;image:RgbaImage}[]=[];
  for(const [role,svg] of artwork()) {
    const doc='<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024">'+defs+svg+'</svg>';
    const data=await sharp(Buffer.from(doc)).ensureAlpha().raw().toBuffer();
    const full={width:size,height:size,data},bounds=computeTightBounds(full,8);
    if(!bounds.w) throw Error('Empty demo part '+role);
    const image=cropRgba(full,bounds);
    layers.push({role,image,bounds});
    await atomicWrite(projectPath(id,'rig/parts',role+'.png'),encodePng(image));
  }
  const landmarks=rigLandmarks(layers,size), composite=blank(size);
  const parts=layers.map(({role,bounds,image},i)=>{
    const part=partMetadata(id,role,role,bounds,size,i,landmarks);
    const mask=layers.find(l=>l.role===part.clipBy);
    if(restVisible(role)) alphaCompositeOver(composite,mask?clippedImage(image,bounds,mask.image,mask.bounds):image,bounds.x,bounds.y);
    return part;
  });
  const rig:RigManifest={version:1,projectId:id,name,canvasWidth:size,canvasHeight:size,landmarks,parts};
  const png=encodePng(composite);
  await atomicWrite(projectPath(id,'master_2k.png'),await sharp(png).resize(2048).png().toBuffer());
  await atomicWrite(projectPath(id,'thumbnail.png'),await sharp(png).resize(384).png().toBuffer());
  const now=new Date().toISOString();
  await saveProject({id,name,isDemo:true,createdAt:now,updatedAt:now,stage0Maps:{},hasRig:false,masterImageUrl:projectUrl(id,'master_2k.png'),thumbnailUrl:projectUrl(id,'thumbnail.png')});
  return saveRig(id,rig);
}
