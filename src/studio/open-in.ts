// Asking another workspace to open a file (Media's "Edit in Model", "Editable copy in Animate").
// Kept tiny so the Media workspace does not load the editors themselves.
import { signal } from '@preact/signals';

/** An exhibit model the Model workspace should open when it shows. */
export const openInModel = signal('');
/** An exhibit SWF movie the Animate workspace should import as an editable copy. */
export const openInAnimate = signal('');
