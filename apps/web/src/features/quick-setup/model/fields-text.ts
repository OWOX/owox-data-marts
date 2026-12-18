const SHOWN_FIELDS = 4;

export const fieldsText = (fields: string[]) =>
  fields.length > SHOWN_FIELDS
    ? `${fields.slice(0, SHOWN_FIELDS).join(', ')} +${String(fields.length - SHOWN_FIELDS)}`
    : fields.join(', ');
