/**
 * The shared contacts service (D33, D34): how a module hands over a person. No module touches the contact tables itself.
 */
import { fromChannel } from './channel-contacts.js';
import { fromWebsiteForm } from './website-leads.js';

export const contacts = { fromWebsiteForm, fromChannel };
