// Studio: the authoring app.

import '../styles/theme.css';
import { render } from 'preact';
import { App } from '../studio/app';
import { api } from '../shared/api';
import { setDoc, workspace } from '../studio/state';

render(<App />, document.getElementById('app')!);

// An exhibit opened from the command line (or still open in the core) comes back.
api('/api/project')
  .then((r) => {
    if (r?.doc) {
      setDoc(r.doc, r.summary);
      workspace.value = 'screens';
    }
  })
  .catch(() => {});
