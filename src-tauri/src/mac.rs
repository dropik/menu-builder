//! PDF, printing and the save window with functions that exist since macOS 10.13 or earlier: an off-screen page of the
//! older `WebView` class is drawn into a PDF, and the PDF is what gets printed.
#![allow(deprecated)]   // what replaced these needs macOS 11 or later
use block2::RcBlock;
use objc2::{AnyThread, DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send, rc::Retained, runtime::{AnyObject, Bool, NSObject}, sel};
use objc2_app_kit::{NSBackingStoreType, NSGraphicsContext, NSModalResponse, NSModalResponseOK, NSPrintCopies, NSPrintInfo, NSPrintJobSavingURL, NSPrintOperation, NSPrintSaveJob, NSPrinter, NSSavePanel, NSView, NSWindow, NSWindowStyleMask};
use objc2_core_foundation::{CFData, CFRetained, CFURL, CGPoint, CGRect, CGSize};
use objc2_core_graphics::{CGContext, CGDataProvider, CGPDFBox, CGPDFContextBeginPage, CGPDFContextClose, CGPDFContextCreateWithURL, CGPDFContextEndPage, CGPDFDocument, CGPDFPage};
use objc2_foundation::{NSArray, NSData, NSNumber, NSRange, NSString, NSURL};
use objc2_web_kit::WebView;
use std::{cell::RefCell, ffi::c_void, panic::AssertUnwindSafe, path::Path, sync::{Mutex, mpsc::{Sender, channel}}, time::{Duration, Instant}};
use tauri::{Manager, WebviewWindow};

use crate::print::Page;

type Res<T> = Result<T, String>;
const POINTS: f64 = 0.75;   // per CSS pixel
const PIXEL: f64 = 25400.0 / 96.0;   // in microns
thread_local! {
    static SHEET: RefCell<Option<(Retained<NSWindow>, Retained<WebView>)>> = const { RefCell::new(None) };
    static PANEL: RefCell<Option<Retained<NSSavePanel>>> = const { RefCell::new(None) };
}

fn rect(y: f64, width: f64, height: f64) -> CGRect { CGRect::new(CGPoint::new(0.0, y), CGSize::new(width, height)) }
fn text(e: impl std::fmt::Display) -> String { e.to_string() }

/// Runs `f` where macOS wants its windows handled, and turns its exceptions into messages.
pub fn on_main<T: Send + 'static>(window: &WebviewWindow, f: impl FnOnce(MainThreadMarker) -> Res<T> + Send + 'static) -> Res<T> {
    let (tx, rx) = channel();
    window.app_handle().run_on_main_thread(move || {
        let r = objc2::exception::catch(AssertUnwindSafe(|| f(MainThreadMarker::new().unwrap())));
        let _ = tx.send(r.unwrap_or_else(|e| Err(format!("macOS: {}", e.map(|e| format!("{e:?}")).unwrap_or_default()))));
    }).map_err(text)?;
    rx.recv().map_err(text)?
}

/// Draws the page, given as XHTML, into a PDF. A menu that is too long continues on further sheets.
pub fn make_pdf(window: &WebviewWindow, page: Page, file: &Path) -> Res<()> {
    let (width, height) = (page.width / PIXEL, page.height / PIXEL);
    on_main(window, move |mtm| unsafe {
        let frame = rect(0.0, width.ceil(), height.ceil());
        let window = NSWindow::initWithContentRect_styleMask_backing_defer(NSWindow::alloc(mtm), frame, NSWindowStyleMask::Borderless, NSBackingStoreType::Buffered, false);
        window.setReleasedWhenClosed(false);
        let view = WebView::initWithFrame_frameName_groupName(WebView::alloc(mtm), frame, None, None).ok_or("la pagina nascosta non si apre")?;
        window.setContentView(Some(&view));
        view.mainFrame().ok_or("manca il riquadro")?.loadData_MIMEType_textEncodingName_baseURL(
            Some(&NSData::with_bytes(page.xhtml.as_bytes())), Some(&NSString::from_str("application/xhtml+xml")), Some(&NSString::from_str("utf-8")), None);
        SHEET.with(|s| *s.borrow_mut() = Some((window, view)));
        Ok(())
    })?;
    let end = Instant::now() + Duration::from_secs(20);
    let script = format!("{}({height})", include_str!("pages.js").trim_end());
    let cuts = loop {
        std::thread::sleep(Duration::from_millis(100));
        // Asking for heights also brings the layout up to date
        let script = script.clone();
        let state = on_main(window, move |_| SHEET.with(|s| unsafe {
            let s = s.borrow(); let (_, view) = s.as_ref().ok_or("manca la pagina")?;
            if view.isLoading() { return Ok(String::new()) }
            Ok(view.stringByEvaluatingJavaScriptFromString(Some(&NSString::from_str(&script))).map(|s| s.to_string()).unwrap_or_default())
        }))?;
        let cuts: Vec<f64> = state.split(' ').filter_map(|n| n.parse().ok()).collect();
        if cuts.len() > 1 { break cuts }
        if Instant::now() > end {
            let _ = on_main(window, |_| { if let Some((w, _)) = SHEET.with(|s| s.borrow_mut().take()) { w.close() } Ok(()) });
            return Err("la pagina da stampare non è pronta".into())
        }
    };
    let file = file.to_path_buf();
    on_main(window, move |mtm| unsafe {
        let (window, view) = SHEET.with(|s| s.borrow_mut().take()).ok_or("manca la pagina")?;
        let content = view.mainFrame().and_then(|f| f.frameView(mtm)).and_then(|v| v.documentView()).ok_or("manca il contenuto")?;
        let last = cuts.len() - 2;
        let drawn: Vec<(f64, Vec<u8>)> = (0..=last).map(|n| {
            let used = if n == last { height } else { cuts[n + 1] - cuts[n] };
            (used, content.dataWithPDFInsideRect(rect(cuts[n], width, used)).to_vec())
        }).collect();
        window.close();
        let paper = rect(0.0, width * POINTS, height * POINTS);
        let url = CFURL::from_file_path(&file).ok_or("percorso non valido")?;
        let to = CGPDFContextCreateWithURL(Some(&url), &paper, None).ok_or("il PDF non si può scrivere")?;
        for (used, data) in &drawn {
            // The drawing has one point per pixel; this brings it to the size of the paper
            let doc = open(data)?;
            CGPDFContextBeginPage(Some(&to), None);
            CGContext::scale_ctm(Some(&to), POINTS, POINTS);
            CGContext::translate_ctm(Some(&to), 0.0, height - used);   // heights count from the bottom
            CGContext::draw_pdf_page(Some(&to), CGPDFDocument::page(Some(&doc), 1).as_deref());
            CGPDFContextEndPage(Some(&to));
        }
        CGPDFContextClose(Some(&to));
        Ok(())
    })
}
fn open(data: &[u8]) -> Res<CFRetained<CGPDFDocument>> {
    let provider = CGDataProvider::with_cf_data(Some(&CFData::from_bytes(data)));
    CGPDFDocument::with_provider(provider.as_deref()).filter(|d| CGPDFDocument::number_of_pages(Some(d)) > 0).ok_or_else(|| "il PDF non si legge".into())
}

struct Sheets { doc: CFRetained<CGPDFDocument>, count: usize, size: CGSize }
define_class!(
    /// The pages of a PDF one above the other, for the printer.
    #[unsafe(super(NSView))]
    #[thread_kind = MainThreadOnly]
    #[ivars = Sheets]
    struct Paper;
    impl Paper {
        #[unsafe(method(drawRect:))]
        fn draw_rect(&self, part: CGRect) {
            let Some(c) = NSGraphicsContext::currentContext() else { return };
            let (c, s) = (c.CGContext(), self.ivars());
            for n in 1..=s.count {
                let place = self.place(n);
                if place.origin.y + 1.0 > part.origin.y + part.size.height || place.origin.y + place.size.height < part.origin.y + 1.0 { continue }
                CGContext::save_g_state(Some(&c));
                CGContext::translate_ctm(Some(&c), 0.0, place.origin.y);
                CGContext::draw_pdf_page(Some(&c), CGPDFDocument::page(Some(&s.doc), n).as_deref());
                CGContext::restore_g_state(Some(&c));
            }
        }
        /// Without this, macOS cuts the view into sheets, and a page a hair wider than the paper gets a second, blank one.
        #[unsafe(method(knowsPageRange:))]
        fn knows_page_range(&self, range: *mut NSRange) -> Bool { unsafe { *range = NSRange::new(1, self.ivars().count) } Bool::YES }
        #[unsafe(method(rectForPage:))]
        fn rect_for_page(&self, page: isize) -> CGRect { self.place(page.max(1) as usize) }
        /// The corner of the paper. macOS would start where the printer can print, and shift the whole page by that margin.
        #[unsafe(method(locationOfPrintRect:))]
        fn location(&self, _part: CGRect) -> CGPoint { CGPoint::new(0.0, 0.0) }
    }
);
impl Paper {
    fn new(mtm: MainThreadMarker, pdf: &[u8]) -> Res<Retained<Self>> {
        let doc = open(pdf)?;
        let (count, size) = (CGPDFDocument::number_of_pages(Some(&doc)), CGPDFPage::box_rect(CGPDFDocument::page(Some(&doc), 1).as_deref(), CGPDFBox::MediaBox).size);
        let this = Self::alloc(mtm).set_ivars(Sheets { doc, count, size });
        Ok(unsafe { msg_send![super(this), initWithFrame: rect(0.0, size.width, size.height * count as f64)] })
    }
    /// Heights count from the bottom, so the first page is the uppermost.
    fn place(&self, page: usize) -> CGRect { let s = self.ivars(); rect(s.count.saturating_sub(page) as f64 * s.size.height, s.size.width, s.size.height) }
}
define_class!(
    /// Told by AppKit when a print job has ended.
    #[unsafe(super(NSObject))]
    #[ivars = Mutex<Option<Sender<bool>>>]
    struct Finished;
    impl Finished {
        #[unsafe(method(printOperationDidRun:success:contextInfo:))]
        fn did_run(&self, _job: &NSPrintOperation, success: bool, _context: *mut c_void) {
            if let Some(f) = self.ivars().lock().unwrap().take() { let _ = f.send(success); }
        }
    }
);

pub enum To { Printer(String), Dialog, /** As a printer would get it; for tests. */ File(String) }
/// Prints a PDF. False means that the printer did not take it, or that the user cancelled.
pub fn print(window: &WebviewWindow, pdf: Vec<u8>, title: String, to: To, copies: i32) -> Res<bool> {
    let (main, (tx, rx)) = (window.clone(), channel());
    on_main(window, move |mtm| unsafe {
        let view = Paper::new(mtm, &pdf)?;
        let info: Retained<NSPrintInfo> = msg_send![&*NSPrintInfo::sharedPrintInfo(), copy];
        info.setPaperSize(view.ivars().size);
        info.setTopMargin(0.0); info.setBottomMargin(0.0); info.setLeftMargin(0.0); info.setRightMargin(0.0);
        info.setHorizontallyCentered(false); info.setVerticallyCentered(false);
        let _: () = msg_send![&*info.dictionary(), setObject: &*NSNumber::new_i32(copies), forKey: NSPrintCopies];
        match &to {
            To::Printer(name) => info.setPrinter(&*NSPrinter::printerWithName(&NSString::from_str(name)).ok_or(format!("La stampante “{name}” non è disponibile."))?),
            To::File(path) => {
                info.setJobDisposition(NSPrintSaveJob);
                let _: () = msg_send![&*info.dictionary(), setObject: &*NSURL::fileURLWithPath(&NSString::from_str(path)), forKey: NSPrintJobSavingURL];
            }
            To::Dialog => {}
        }
        let dialog = matches!(to, To::Dialog);
        let job = NSPrintOperation::printOperationWithView_printInfo(&view, &info);
        job.setShowsPrintPanel(dialog); job.setShowsProgressPanel(dialog);
        job.setJobTitle(Some(&NSString::from_str(&title)));
        let finished: Retained<Finished> = { let this = Finished::alloc().set_ivars(Mutex::new(Some(tx))); msg_send![super(this), init] };
        let (target, window): (&AnyObject, &NSWindow) = (&finished, &*main.ns_window().map_err(text)?.cast::<NSWindow>());
        job.runOperationModalForWindow_delegate_didRunSelector_contextInfo(window, Some(target), Some(sel!(printOperationDidRun:success:contextInfo:)), std::ptr::null_mut());
        std::mem::forget(finished);   // AppKit does not keep it alive
        Ok(())
    })?;
    rx.recv().map_err(text)
}

/// The system's save window. The usual library for it needs macOS 11. Returns None when cancelled.
pub fn choose_file(window: &WebviewWindow, folder: Option<String>, name: String, extension: String) -> Res<Option<String>> {
    let (main, (tx, rx)) = (window.clone(), channel());
    on_main(window, move |mtm| unsafe {
        let panel = NSSavePanel::savePanel(mtm);
        panel.setAllowedFileTypes(Some(&NSArray::from_retained_slice(&[NSString::from_str(&extension)])));
        panel.setNameFieldStringValue(&NSString::from_str(&name));
        if let Some(f) = folder.filter(|f| Path::new(f).is_dir()) { panel.setDirectoryURL(Some(&NSURL::fileURLWithPath(&NSString::from_str(&f)))) }
        let window = &*main.ns_window().map_err(text)?.cast::<NSWindow>();
        let answer = RcBlock::new(move |r: NSModalResponse| {
            let panel = PANEL.with(|p| p.borrow_mut().take());
            let _ = tx.send(if r == NSModalResponseOK { panel.and_then(|p| p.URL()).and_then(|u| u.path()).map(|p| p.to_string()) } else { None });
        });
        PANEL.with(|p| *p.borrow_mut() = Some(panel.clone()));
        panel.beginSheetModalForWindow_completionHandler(window, &answer);
        Ok(())
    })?;
    rx.recv().map_err(text)
}
