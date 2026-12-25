-- Update prediction bucket constraints to exact 3 buckets: 0-5, 6-10, 11+
ALTER TABLE predictions DROP CONSTRAINT IF EXISTS predictions_bucket_label_check;
ALTER TABLE predictions DROP CONSTRAINT IF EXISTS predictions_bucket_index_check;
ALTER TABLE predictions DROP CONSTRAINT IF EXISTS predictions_actual_bucket_check;

UPDATE predictions
SET bucket_label = CASE
    WHEN bucket_index <= 1 THEN '0-5'
    WHEN bucket_index = 2 THEN '6-10'
    ELSE '11+'
  END,
  bucket_index = CASE
    WHEN bucket_index <= 1 THEN 0
    WHEN bucket_index = 2 THEN 1
    ELSE 2
  END
WHERE bucket_label NOT IN ('0-5', '6-10', '11+');

ALTER TABLE predictions
  ADD CONSTRAINT predictions_bucket_label_check
  CHECK (bucket_label IN ('0-5', '6-10', '11+'));

ALTER TABLE predictions
  ADD CONSTRAINT predictions_bucket_index_check
  CHECK (bucket_index >= 0 AND bucket_index <= 2);

ALTER TABLE predictions
  ADD CONSTRAINT predictions_actual_bucket_check
  CHECK (actual_bucket IS NULL OR (actual_bucket >= 0 AND actual_bucket <= 2));
