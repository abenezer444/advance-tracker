There are a few issues here that I'd like to see fixed before merging. The main concern is that the route doesn't verify whether an advance belongs to the company making the request. There are also some problems with how payments are handled that could lead to incorrect balances or inconsistent data.

Blocking issues

1. There's no check that the advance belongs to the user's company.

All the queries use req.params.id without checking which company the advance belongs to. req.user.companyId isn't used at all. This means a logged-in user could potentially access or modify another company's advance if they know or guess its ID. They could view its balance, add payments, or even mark it as paid_off.

Suggested fix: Fetch the advance using both its ID and the company ID from req.user.companyId. If there's no matching record, return a 404 before making any changes. I'd also include company_id in the sum and update queries rather than relying only on the initial check.

2. company_id isn't included when inserting a payment.

The insert doesn't set company_id. If the column is required, the query will fail. If it's nullable, the payment could be saved without a company association, which would cause problems when retrieving payments by company.

Suggested fix: Include company_id in the insert and get its value directly from req.user.companyId, not the request body. The database column should also be NOT NULL if it isn't already. We could go a step further and add a composite foreign key on (advance_id, company_id) to prevent payments from being associated with advances belonging to a different company.

3. Returned payments are still counted towards the amount paid.

The current sum doesn't exclude returned payments. For example, if someone takes an advance of 1,000, pays 400, and that payment is later returned, a new payment of 600 could cause the advance to be marked as paid_off, even though there's still 400 outstanding.

Suggested fix: Exclude returned payments from the sum. If returned can be NULL, use returned IS NOT TRUE rather than returned = false so those records are handled correctly too.

4. The payment is inserted before validation, and there's no transaction covering the whole operation.

This can cause a few problems:

If the advance doesn't exist and there's no foreign key constraint to catch it, the payment gets inserted before advance.rows[0].payback throws an error.

If the sum or status update fails, the payment is already saved, leaving the advance in an inconsistent state.

The user might see an error and retry, resulting in the same payment being recorded twice.

Suggested fix: First, verify that the advance exists and belongs to the user's company. Then handle the insert, sum calculation, and status update in a single transaction using the same database client.

I'd also lock the advance row using SELECT ... FOR UPDATE at the start of the transaction. Otherwise, two payments coming in at the same time could both calculate the balance without seeing each other's changes, potentially leaving the advance with the wrong status.

Overall: I'd address these four issues before merging, especially the company ownership check and transaction handling. They're important for making sure users can only modify their own company's advances and that payment records and balances stay consistent.
