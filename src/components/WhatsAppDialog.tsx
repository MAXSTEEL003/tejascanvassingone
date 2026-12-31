import { createRoot } from 'react-dom/client';
import { AlertTriangle, MessageCircle, X } from 'lucide-react';
import type { SavedContact } from '../utils/whatsAppDirectory';

type Review = {
  contact: SavedContact;
  action: 'retry' | 'resend' | 'placement' | 'buyerDraft' | 'supplierDraft';
  order?: string;
  line?: string;
};
const labels = {
  retry: 'Confirm & Retry',
  resend: 'Confirm & Resend',
  placement: 'Confirm Number',
  buyerDraft: 'Open Draft',
  supplierDraft: 'Open Draft',
};

function showDialog(content: Review | { message: string }): Promise<boolean> {
  return new Promise(resolve => {
    const dialog = document.createElement('dialog');
    dialog.className = 'm-auto w-[min(420px,92vw)] rounded-3xl border border-black/10 bg-white p-0 text-neutral-950 shadow-2xl backdrop:bg-black/45 backdrop:backdrop-blur-sm dark:border-white/15 dark:bg-neutral-950 dark:text-white';
    dialog.setAttribute('aria-label', 'WhatsApp');
    document.body.appendChild(dialog);
    const root = createRoot(dialog);
    const review = 'contact' in content ? content : null;
    const contact = review?.contact;
    const supplier = review?.action === 'supplierDraft';
    const cancel = () => dialog.close('cancel');
    const onBack = () => cancel();
    window.addEventListener('popstate', onBack);
    dialog.onclose = () => {
      window.removeEventListener('popstate', onBack);
      root.unmount();
      dialog.remove();
      resolve(dialog.returnValue === 'approve');
    };
    root.render(
      <div className="p-5 sm:p-6" ref={node => { if (node && !dialog.open) dialog.showModal(); }}>
        <div className="flex items-center gap-3">
          <span className="rounded-2xl bg-emerald-500/10 p-2.5 text-emerald-700 dark:text-emerald-400"><MessageCircle size={23}/></span>
          <div className="flex-1">
            <h2 className="text-lg font-semibold tracking-tight">{review ? 'Confirm WhatsApp number' : 'WhatsApp'}</h2>
            {review?.order && <p className="text-sm text-neutral-500 dark:text-neutral-400">{review.order}{review.line && ' · ' + review.line}</p>}
          </div>
          <button type="button" aria-label="Close" onClick={cancel} className="rounded-full bg-neutral-100 p-2 dark:bg-neutral-800"><X size={16}/></button>
        </div>
        {review && contact && <>
          <div className="mt-5 rounded-2xl bg-neutral-100 p-4 dark:bg-neutral-900">
            <p className="text-xs font-medium text-neutral-600 dark:text-neutral-400">{supplier ? 'Supplier' : 'Buyer'} · {contact.id}</p>
            <p className="mt-1 text-sm font-semibold [overflow-wrap:anywhere]">{contact.name}</p>
            <p className="mt-2 text-2xl font-semibold tracking-tight tabular-nums">+91 {contact.phone.slice(2, 7)} {contact.phone.slice(7)}</p>
          </div>
          {(contact.shared || contact.bundled) && <div className="mt-3 flex gap-2 rounded-xl bg-amber-500/10 p-3 text-sm text-amber-900 dark:text-amber-200">
            <AlertTriangle size={17} className="mt-0.5 shrink-0"/>
            <div>{contact.shared && <p>Other contacts share this number. Check the recipient before continuing.</p>}
              {contact.bundled && <p>This number comes from the directory. Check that it’s current.</p>}</div>
          </div>}
          {review.action !== 'buyerDraft' && <p className="mt-4 text-sm text-neutral-600 dark:text-neutral-400">We’ll remember this number for this {supplier ? 'supplier' : 'buyer'}.</p>}
        </>}
        {'message' in content && <p className="mt-4 text-sm">{content.message}</p>}
        <div className="mt-5 flex flex-wrap gap-2 text-sm font-semibold">
          {review && <button type="button" onClick={cancel} className="min-h-11 grow rounded-xl bg-neutral-100 px-4 dark:bg-neutral-800">{review.action === 'placement' ? 'Skip WhatsApp' : 'Cancel'}</button>}
          <button type="button" onClick={() => dialog.close('approve')} className="min-h-11 grow rounded-xl bg-emerald-700 px-4 text-white hover:bg-emerald-800">{review ? labels[review.action] : 'Close'}</button>
        </div>
      </div>
    );
  });
}

export const confirmContact = (contact: SavedContact, action: Review['action'], order?: string, line?: string) =>
  showDialog({ contact, action, order, line });
export const whatsAppNotice = (message: string) => showDialog({ message });
