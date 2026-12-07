"""Stores a Maia-3 ONNX export's weights in fp16, halving the download.

Only the large float32 initializers (the weights) are stored as fp16, each
followed by a Cast back to float32; every operation still runs in float32.
A full fp16 conversion (activations included) matched fp32 on CPU, but on
WebGPU it shifted Maia's policy noticeably (mean total variation 0.04, top
move changed in 6% of positions; see the README). onnxruntime folds the
Casts when it loads the model, so inference costs the same as fp32.
"""
import sys

import numpy as np
import onnx
from onnx import helper, numpy_helper

MIN_ELEMENTS = 1024  # small tensors (biases, norms, constants) stay fp32

src, dest = sys.argv[1], sys.argv[2]
model = onnx.load(src)
graph = model.graph
casts = []
for init in graph.initializer:
    if init.data_type != onnx.TensorProto.FLOAT:
        continue
    arr = numpy_helper.to_array(init)
    if arr.size < MIN_ELEMENTS:
        continue
    name = init.name
    half = numpy_helper.from_array(arr.astype(np.float16), name + "__fp16")
    init.CopyFrom(half)
    casts.append(helper.make_node("Cast", [name + "__fp16"], [name], to=onnx.TensorProto.FLOAT, name=name + "__cast"))
# Casts go first so every consumer comes after its weight (topological order).
nodes = casts + list(graph.node)
del graph.node[:]
graph.node.extend(nodes)
onnx.checker.check_model(model)
onnx.save(model, dest)
print(f"{len(casts)} weights stored as fp16")
