import { View, div, image } from 'gpui-kit';
import { exists } from 'fs/promises';
import { h_flex, v_flex, Editor, EditorState } from 'gpui-base';
import { lineRange } from './remote.js';
import { exec, readTextFile, closeOverlay, panes, machines, spaces, props, run, theme, window, checking, shared, setShared, nextCommand, appHome, settings } from 'herdr';
import { identifyPreview, retainedSlots } from './slots.js';

export default class LinkPreview extends View {
  init(_props,cx) {
    this.size = {width:520,height:420};
    this.handle = cx.focus_handle();
    if (checking()) return;
    const p = props();
    if (p?.remoteText && p.overlay && p.machine && p.file) {
      this.handle.focus();
      this.loadText(p,cx);
      return;
    }
    cx.spawn(async () => {
      for (;;) if ((await nextCommand()) === 'focus') this.handle.focus();
    });
  }

  loadText(p,cx) {
    this.message = 'Reading '+p.machine+'…';
    cx.spawn(async cx => {
      try {
        const text = await readTextFile(p.file,{on:p.machine});
        if (this.closed) return;
        if (text === null || text.includes('\0')) throw Error();
        const ext = p.file.split('.').pop().toLowerCase();
        const language = ({ts:'js',tsx:'js',jsx:'js',svg:'html',vue:'html',jsonc:'json'})[ext] || ext;
        const t = theme();
        this.code = EditorState.new({language,readonly:true,value:text,syntax:{
          keyword:t.ansi5,string:t.ansi2,comment:t.dim,function:t.ansi4,type:t.ansi3,number:t.ansi1,constant:t.ansi6,
        }});
        if (p.line) {
          const range = lineRange(text,p.line,p.column);
          if (range) this.code.set_selected_range(range);
        }
        this.code.focus();
      } catch { this.message = 'Cannot read this file. Check the connection and path. Text previews are limited to 1 MiB.'; }
      if (!this.closed) cx.notify();
    });
  }

  textView(p,t) {
    const close = () => closeOverlay(p.overlay);
    const context = [p.file,p.line,p.column].filter(Boolean).join(':');
    return v_flex().id('remote-source').track_focus(this.handle).size_full().min_h(0).bg(t.background).text_color(t.foreground)
      .on_key_down((e,cx) => { if (e.key === 'escape') { cx.stop_propagation(); close(); } })
      .child(h_flex().h(36).px(12).gap(10).items_center().flex_none().text_size(12).bg(t.chrome)
        .child(div().max_w(154).truncate().font_medium().tooltip(p.machine).child(p.machine))
        .child(div().flex_1().min_w(0).truncate().tooltip(context).child(context))
        .child(div().text_color(t.muted).child('Read only'))
        .child(div().id('close-source').py(4).px(6).rounded(5).cursor_pointer().hover(e=>e.bg(t.hover))
          .tooltip('Close preview · Esc').on_click(close).child('Esc')))
      .child(this.code ? Editor.new(this.code).font_family('JetBrains Mono').text_size(13).flex_1().min_h(0)
        : div().p(14).text_size(12).text_color(t.muted).child(this.message));
  }

  closePane() {
    if (this.id && panes().some(p => p.pane === this.id && p.mod === 'link-opener')) run('pane.close',{pane:this.id});
  }

  close() {
    this.closed = true;
    this.code?.release();
    // Closing a view may just mean switching layouts or losing a remote.
    // Registrations are pruned by the next link action against live panes.
  }

  inspect(cached,revision,cx) {
    this.cached = cached;
    this.revision = revision;
    this.original = false;
    this.pixels = null;
    this.missing = !cached;
    this.invalid = false;
    if (!cached || checking()) return;
    cx.spawn(async cx => {
      const path = appHome()+'/'+cached;
      let found = false;
      try { found = await exists(path); } catch {}
      if (this.cached !== cached || this.revision !== revision) return;
      // A restored remote pane can refer to a snapshot on another computer.
      if (!found) { this.missing = true; cx.notify(); return; }
      if (window()?.platform !== 'macos') return;
      try {
        const r = await exec('/usr/bin/sips',['-g','pixelWidth','-g','pixelHeight',path]);
        const w = Number(r.stdout.match(/pixelWidth: (\d+)/)?.[1]), h = Number(r.stdout.match(/pixelHeight: (\d+)/)?.[1]);
        if (this.cached !== cached || this.revision !== revision) return;
        if (r.code === 0 && w && h) this.pixels = {w,h};
        else if (!cached.endsWith('.svg')) this.invalid = true;
        cx.notify();
      } catch {} // Vector files may have no intrinsic pixel dimensions.
    });
  }

  render(cx) {
    const p = props() ?? {}, t = theme(), ps = panes();
    if (p.remoteText && p.overlay && p.machine && p.file) return this.textView(p,t);
    const hosts = machines();
    const slots = retainedSlots(shared('sheet.previews'),ps,hosts);
    const current = slots[p.slot];
    const id = current && identifyPreview(p,slots,ps);
    const owner = id && spaces().find(s => s.tabs.some(t => t.id === current.tab));
    if (!owner || (owner.machine ?? null) !== (current.machine ?? null)) {
      this.id = null;
      return v_flex().size_full().p(14).justify_center().text_size(12).text_color(t.muted)
        .child('Preview unavailable on this computer. Open the original image link here.');
    }
    this.id = id;
    if (!current.pane && !checking()) {
      const {requested,before,...entry} = current;
      setShared('sheet.previews',{...slots,[p.slot]:{...entry,pane:id}});
    }
    const {file,cached,keep,machine,revision} = current;
    const online = !machine || hosts.some(m => m.name === machine && m.layout === 'ready');
    if (this.cached !== cached || this.revision !== revision) this.inspect(cached,revision,cx);
    const inline = machine && this.size.width >= 240;
    const filename = file?.split('/').pop() || 'Preview';
    const {w,h} = this.pixels ?? {};
    const size = w ? w+' × '+h : '';
    const tooltip = [machine,file,size].filter(Boolean).join(' · ');
    const maxW = Math.max(1, this.size.width - 32), maxH = Math.max(1,this.size.height - (inline ? 62 : 88));
    const scale = this.original ? 1 : Math.min(1,maxW/w,maxH/h);
    const button = (label, tip, action) => h_flex().id('preview-'+label).h(24).px(6).items_center().rounded(5).flex_none()
      .tooltip(tip).accessibility_label(tip).cursor_pointer().hover(e=>e.bg(t.hover)).on_click(action).child(label);
    return v_flex().id('preview').size_full().min_h(0).overflow_hidden().bg(t.chrome).text_size(11.5).text_color(t.foreground)
      .track_focus(this.handle).on_key_down((e,cx) => { if(e.key==='escape' && online && this.id) {cx.stop_propagation();this.closePane();} })
      .on_size_change((size,cx) => { this.size={width:size.width/settings().zoom,height:size.height/settings().zoom};cx.notify(); })
      .when(!inline, el => el.child(h_flex().h(26).px(10).items_center().gap(6).bg(t.background)
        .child(div().flex_1().min_w(0).truncate().tooltip(tooltip).child(filename))
        .when(!!w, el => el.child(div().text_color(t.muted).child(size)))))
      .child(h_flex().h(30).px(4).gap(2).bg(t.background).items_center().flex_none()
        .when(!!inline, el => el.child(div().pl(6).flex_1().min_w(0).truncate().tooltip(tooltip).child(filename))
          .when(!!w && this.size.width >= 320, el => el.child(div().pr(4).text_color(t.muted).child(size))))
        .when(!!w, el=>el.child(button(this.original?'Fit':'1:1','Toggle original size',(_e,cx)=>{ this.original=!this.original;cx.notify(); })))
        .when(!!this.id,el=>el.child(button(keep?'Unpin':'Keep', 'Keep this image and open the next in another split',()=>{
          const live=retainedSlots(shared('sheet.previews'),panes(),machines());
          if (live[p.slot]?.pane === this.id) setShared('sheet.previews',{...live,[p.slot]:{...live[p.slot],keep:!keep}});
        })))
        .when(!machine && !!file && window()?.platform==='macos',el=>el.child(button('Open','Open in default app',()=>exec('open',[file])))
          .when(this.size.width>240,el=>el.child(button('Finder','Reveal in Finder',()=>exec('open',['-R',file])))))
        .when(!inline,el => el.child(div().flex_1()))
        .when(online && !!this.id,el=>el.child(button('×','Close preview · Esc',()=>this.closePane()))))
      .child(v_flex().id('preview-scroll').flex_1().min_h(0).p(12).overflow_scrollbar()
        .when(!this.original,el=>el.items_center().justify_center())
        .when(this.missing || !cached,el=>el.child(div().p(8).text_color(t.muted)
          .child('Snapshot unavailable on this computer. Open the image link again.')))
        .when(this.invalid,el=>el.child(div().p(8).text_color(t.muted).child('Cannot decode this image. Check the original file.')))
        .when(!!cached && !this.missing && !this.invalid,el=>el.child(image(cached).flex_none().when(!!w,img=>img.w(w*scale).h(h*scale))
          .when(!w,img=>img.max_w(maxW).max_h(maxH)))));
  }
}
