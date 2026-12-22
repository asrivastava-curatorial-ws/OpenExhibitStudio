// The whole flash.* runtime, registered; and what the compiler needs to know of it.
import { DEFS, GLOBALS } from './core';
import './events';
import './geom';
import './filters';
import './display';
import './text';
import './services';
import './transitions';
import type { Catalog } from '../compiler';

export const CATALOG: Catalog = { defs: DEFS, globals: GLOBALS };
