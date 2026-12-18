import { View, div, image, svg } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { exec, panes, props, run, theme, window, checking, shared, setShared, nextCommand, appHome, settings } from 'herdr';
import { identifyPreview, liveSlots } from './slots.js';

export default class LinkPreview extends View {
  init(_props,cx) {
    this.size = {width:520,height:420};
    this.handle = cx.focus_handle();
    if (checking()) return;
    cx.spawn(async () => {
      for (;;) if ((await nextCommand()) === 'focus') this.handle.focus();
    });
  }

  closePane() {
    if (this.id && panes().some(p => p.pane === this.id && p.mod === 'link-opener')) run('pane.close',{pane:this.id});
  }

  close() {
    if (!this.id) return;
    const slots = {...shared('sheet.previews')};
    if (slots[this.slot]?.pane !== this.id) return;
    delete slots[this.slot];
    setShared('sheet.previews',slots);
  }

  inspect(cached,cx) {
    this.cached = cached;
    this.original = false;
    this.pixels = null;
    if (!cached || checking() || window()?.platform !== 'macos') return;
    cx.spawn(async cx => {
      try {
        const r = await exec('/usr/bin/sips',['-g','pixelWidth','-g','pixelHeight',appHome()+'/'+cached]);
        const w = Number(r.stdout.match(/pixelWidth: (\d+)/)?.[1]), h = Number(r.stdout.match(/pixelHeight: (\d+)/)?.[1]);
        if (this.cached === cached && w && h) { this.pixels = {w,h}; cx.notify(); }
      } catch {} // Vector files may have no intrinsic pixel dimensions.
    });
  }

  render(cx) {
    const p = props() ?? {}, t = theme(), ps = panes();
    const slots = liveSlots(shared('sheet.previews'),ps);
    this.slot = p.slot;
    if (p.slot && !this.id && !checking()) {
      this.id = identifyPreview(p,slots,ps);
      if (this.id && !slots[p.slot]) {
        slots[p.slot] = {pane:this.id,tab:p.tab,file:p.file,cached:p.cached};
        setShared('sheet.previews',slots);
      }
    }
    const current = slots[p.slot] ?? p;
    const {file,cached,keep} = current;
    if (this.cached !== cached) this.inspect(cached,cx);
    const {w,h} = this.pixels ?? {};
    const maxW = Math.max(1, this.size.width - 32), maxH = Math.max(1,this.size.height - 88);
    const scale = this.original ? 1 : Math.min(1,maxW/w,maxH/h);
    const button = (label, tip, action) => h_flex().id('preview-'+label).h(24).px(6).items_center().rounded(5).flex_none()
      .tooltip(tip).accessibility_label(tip).cursor_pointer().hover(e=>e.bg(t.hover)).on_click(action).child(label);
    return v_flex().id('preview').size_full().min_h(0).overflow_hidden().bg(t.chrome).text_size(11.5).text_color(t.foreground)
      .track_focus(this.handle).on_key_down((e,cx) => { if(e.key==='escape' && this.id) {cx.stop_propagation();this.closePane();} })
      .on_size_change((size,cx) => { this.size={width:size.width/settings().zoom,height:size.height/settings().zoom};cx.notify(); })
      .child(h_flex().h(26).px(10).items_center().gap(6).bg(t.background)
        .child(div().flex_1().truncate().tooltip(file || '').child(file?.split('/').pop() || 'Preview'))
        .when(!!w, el => el.child(div().text_color(t.muted).child(w+' × '+h))))
      .child(h_flex().h(30).px(4).gap(2).bg(t.background).items_center()
        .when(!!w, el=>el.child(button(this.original?'Fit':'1:1','Toggle original size',(_e,cx)=>{ this.original=!this.original;cx.notify(); })))
        .when(!!this.id,el=>el.child(button(keep?'Unpin':'Keep', 'Keep this image and open the next in another split',()=>{
          const live=liveSlots(shared('sheet.previews'),panes());
          if (live[p.slot]) setShared('sheet.previews',{...live,[p.slot]:{...live[p.slot],keep:!keep}});
        })))
        .when(!!file && window()?.platform==='macos',el=>el.child(button('Open','Open in default app',()=>exec('open',[file])))
          .when(this.size.width>240,el=>el.child(button('Finder','Reveal in Finder',()=>exec('open',['-R',file])))))
        .child(div().flex_1())
        .when(!!this.id,el=>el.child(button('×','Close preview · Esc',()=>this.closePane()))))
      .child(v_flex().id('preview-scroll').flex_1().min_h(0).p(12).overflow_scrollbar()
        .when(!this.original,el=>el.items_center().justify_center())
        .when(!!cached,el=>el.child(image(cached).flex_none().when(!!w,img=>img.w(w*scale).h(h*scale))
          .when(!w,img=>img.max_w(maxW).max_h(maxH)))));
  }
}
