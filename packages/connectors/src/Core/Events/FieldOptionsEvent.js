/**
 * Copyright (c) OWOX, Inc.
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

// packages/connectors/src/Core/Events/FieldOptionsEvent.js
import { BaseEvent } from './BaseEvent.js';
import { EVENT_TYPE } from '../../Constants/CommonConstants.js';

/**
 * Carries the values a parameter's `optionsFrom` request offers, for a picker.
 * Emitted once by the runner's OW_FIELD_OPTIONS mode.
 */
export class FieldOptionsEvent extends BaseEvent {
  constructor(options = [], truncated = false, dropped = 0) {
    super(EVENT_TYPE.FIELD_OPTIONS);
    this.options = Array.isArray(options) ? options : [];
    this.truncated = Boolean(truncated);
    this.dropped = dropped;
  }

  toJSON() {
    return {
      ...super.toJSON(),
      options: this.options,
      truncated: this.truncated,
      dropped: this.dropped,
    };
  }

  static fromJSON(json) {
    const parsed = typeof json === 'string' ? JSON.parse(json) : json;
    if (parsed === null || typeof parsed !== 'object') {
      throw new Error(
        `Invalid event JSON: expected object, got ${parsed === null ? 'null' : typeof parsed}`
      );
    }
    if (parsed.type !== EVENT_TYPE.FIELD_OPTIONS) {
      throw new Error(
        `Invalid event type for FieldOptionsEvent: expected "${EVENT_TYPE.FIELD_OPTIONS}", got "${parsed.type}"`
      );
    }
    const event = new FieldOptionsEvent(parsed.options, parsed.truncated, parsed.dropped);
    event.timestamp = parsed.timestamp;
    return event;
  }
}
