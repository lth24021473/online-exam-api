# So sánh hiệu năng Pha 1 và Pha 2 — Kaggle CPU

## Kết quả tổng thể

| Chỉ số | Pha 1 | Pha 2 | Thay đổi |
| --- | ---: | ---: | ---: |
| Request hoàn tất | 8.228 | 8.856 | +628 (+7,63%) |
| Throughput | 137,133 request/s | 147,600 request/s | +10,467 request/s (+7,63%) |
| Độ trễ p50 | 8,532 ms | 3,444 ms | −5,088 ms (−59,63%) |
| Độ trễ p95 | 15,815 ms | 9,208 ms | −6,607 ms (−41,78%) |
| Độ trễ p99 | 23,281 ms | 13,316 ms | −9,965 ms (−42,80%) |
| Lỗi HTTP/JSON | 0 | 0 | Không đổi |

Độ trễ thấp hơn là tốt hơn. Pha 2 tăng throughput khoảng 7,63% và giảm độ trễ tổng thể ở cả ba mốc p50/p95/p99.

## Theo endpoint

Các độ trễ trong từng ô theo thứ tự p50 / p95 / p99, đơn vị ms. Phần thay đổi là phần trăm Pha 2 so với Pha 1.

| Endpoint | Pha 1 | Pha 2 | Thay đổi p50 / p95 / p99 |
| --- | ---: | ---: | ---: |
| `GET /users/me` | 6,913 / 10,529 / 17,093 | 2,921 / 4,804 / 7,512 | −57,7% / −54,4% / −56,1% |
| `GET /exams` | 7,370 / 12,247 / 19,548 | 3,036 / 6,147 / 10,884 | −58,8% / −49,8% / −44,3% |
| `GET /exams/{id}` | 13,689 / 19,833 / 31,102 | 3,393 / 6,485 / 12,453 | −75,2% / −67,3% / −60,0% |
| `GET /attempts?page=1&limit=10` | 9,052 / 13,931 / 21,927 | 7,415 / 11,730 / 17,926 | −18,1% / −15,8% / −18,2% |

Trong lượt chạy với mã mới nhất, cả bốn endpoint đều giảm độ trễ ở cả ba percentile.

## So với lượt Pha 2 trước

| Chỉ số | Pha 2 trước (`f0bcc0`) | Mã mới nhất (`38844c`) | Thay đổi |
| --- | ---: | ---: | ---: |
| Request hoàn tất | 8.588 | 8.856 | +268 (+3,12%) |
| Throughput | 143,133 request/s | 147,600 request/s | +4,467 request/s (+3,12%) |
| Độ trễ p50 | 6,532 ms | 3,444 ms | −3,088 ms (−47,27%) |
| Độ trễ p95 | 11,872 ms | 9,208 ms | −2,664 ms (−22,44%) |
| Độ trễ p99 | 18,036 ms | 13,316 ms | −4,720 ms (−26,17%) |
| Lỗi HTTP/JSON | 0 | 0 | Không đổi |

## Điều kiện đo và giới hạn

- Cả hai lượt dùng Kaggle Linux CPU-only, 10 VU, warmup 10 giây, cửa sổ đo 60 giây, cùng bốn GET đã xác thực và cùng dataset `phase1-v1` (10 học sinh, 1 đề, 20 câu, 4 đáp án/câu, 1 bài nộp/học sinh).
- Runtime hiển thị giống nhau: 4 × Intel Xeon CPU @ 2.20GHz, Node 24.12.0, MongoDB 8.0.30, k6 1.6.1.
- Hai lần đo diễn ra vào 2026-10-05 và 2026-12-04; vì không chạy đồng thời trên cùng máy Kaggle, đây là tín hiệu so sánh theo hướng, không phải phép thử A/B loại bỏ hoàn toàn biến động hạ tầng.
- Báo cáo Pha 2 mới nhất dùng source package SHA-256 `974e433fbb944efb3bb495a1eafee8f9afef9129728ebfc08ce40479e0e3ea2f` và source hiện tại có thay đổi chưa commit.

## Nguồn

- Pha 1: `kaggle-cpu-2026-10-05T16-20-34-295Z-3cad7c` — [báo cáo gốc](kaggle-cpu-2026-10-05T16-20-34-295Z-3cad7c.md).
- Pha 2 mới nhất: `kaggle-cpu-2026-12-04T16-20-00-991Z-38844c` — [Kaggle notebook](https://www.kaggle.com/code/hiesew1115/online-exam-phase-2-kaggle-cpu). Report Markdown, summary JSON và runtime JSON nằm trong Output của notebook tại `phase1-baseline-results/6cfc59e3d1fa`.
- Lượt Pha 2 trước để đối chiếu: `kaggle-cpu-2026-12-04T15-29-17-990Z-f0bcc0`, chạy gói SHA-256 `e9393f54fcd139b61d33c45d9661fc2089e8c293197b0099e09d7112c4d42d3f`.

## Kiểm thử tải Pha 2 ở 400 VU

Lượt `kaggle-cpu-2026-12-04T17-37-10-164Z-b573b5` đạt 400/400 VU, 1.057,600 request/s, p95 424,426 ms và 0 lỗi trên 63.456 request (0%); lượt đo đạt ngưỡng lỗi benchmark dưới 1%. [Báo cáo 400 VU](kaggle-cpu-2026-12-04T17-37-10-164Z-b573b5.md).
