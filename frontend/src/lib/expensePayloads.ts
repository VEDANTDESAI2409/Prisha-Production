export interface ExpenseFormState {
  title: string;
  expenseDate: string;
  category: string;
  amountInr: string;
  paymentMethod: string;
  paidTo: string;
  orderId: string;
  description: string;
  editReason: string;
}

export function buildExpenseSavePayload(input: {
  editingId: string | null;
  form: ExpenseFormState;
  amountPaise: number;
  receiptFile: File | Blob | null;
  removeReceipt?: boolean;
}): {
  method: 'POST' | 'PUT';
  path: string;
  body: FormData | Record<string, unknown>;
} {
  const { editingId, form, amountPaise, receiptFile, removeReceipt } = input;
  const method: 'POST' | 'PUT' = editingId ? 'PUT' : 'POST';
  const path = editingId ? `/api/expenses/${editingId}` : '/api/expenses';

  if (receiptFile) {
    const fd = new FormData();
    fd.append('title', form.title);
    fd.append('category', form.category);
    fd.append('amountPaise', String(amountPaise));
    fd.append('expenseDate', form.expenseDate);
    fd.append('paymentMethod', form.paymentMethod);
    fd.append('paidTo', form.paidTo);
    fd.append('description', form.description || '');
    fd.append('orderId', form.orderId || '');
    if (editingId) {
      fd.append('editReason', form.editReason || 'Updated expense and receipt');
    }
    fd.append('receipt', receiptFile);
    return { method, path, body: fd };
  }

  return {
    method,
    path,
    body: {
      title: form.title,
      category: form.category,
      amountPaise,
      expenseDate: form.expenseDate,
      paymentMethod: form.paymentMethod,
      paidTo: form.paidTo,
      description: form.description || null,
      orderId: form.orderId || null,
      ...(editingId
        ? {
            editReason: form.editReason || 'Updated expense',
            ...(removeReceipt ? { removeReceipt: true } : {}),
          }
        : {}),
    },
  };
}
