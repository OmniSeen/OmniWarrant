// Hands the dashboard's translator to the shared code that builds sentences (src/shared/i18n-mark.ts, `say`). main.tsx imports this
// first, so that no screen or constant is built before it. The server, the command line and the tests keep the English default.
import { setSharedTranslator } from "../../../src/shared/i18n-mark";
import { intlLocale, t } from "./index";

setSharedTranslator(t, intlLocale);
