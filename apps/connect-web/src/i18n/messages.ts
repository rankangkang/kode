import { getCurrentMessages, mFallback, type M } from "gt-react";
export const m: M = (message, values) => (getCurrentMessages() ?? mFallback)(message, values);
